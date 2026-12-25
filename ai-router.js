export async function checkCapabilities() {
    const check = async (name, opts) => {
        if (!(name in self)) return "missing";
        try {
            return await self[name].availability(opts);
        } catch {
            return "unavailable";
        }
    };

    return {
        LanguageDetector: await check("LanguageDetector"),
        Summarizer: await check("Summarizer", { type: "key-points", format: "markdown" }),
        Rewriter: await check("Rewriter", { tone: "more-casual" }),
        LanguageModel: await check("LanguageModel"),
    };
}

async function detectLanguage(sampleText, fallback = "en") {
    if (!("LanguageDetector" in self)) return fallback;
    const detector = await LanguageDetector.create();
    try {
        const results = await detector.detect(sampleText.slice(0, 1000));
        return results[0]?.confidence > 0.6 ? results[0].detectedLanguage : fallback;
    } finally {
        detector.destroy();
    }
}

function splitBySentences(text, maxChars) {
    const sentences = text.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [text];
    const chunks = [];
    let current = "";

    for (const s of sentences) {
        if ((current + s).length > maxChars && current) {
            chunks.push(current.trim());
            current = s;
        } else {
            current += s;
        }
    }
    if (current.trim()) chunks.push(current.trim());
    return chunks;
}

async function summarizeRecursively(summarizer, text, signal, onDelta) {
    const usage = await summarizer.measureInputUsage(text);
    if (usage <= summarizer.inputQuota) {
        let acc = "";
        for await (const chunk of summarizer.summarizeStreaming(text, { signal })) {
            acc = chunk.startsWith(acc) ? chunk : acc + chunk;
            onDelta?.(acc);
        }
        return acc;
    }

    // Split into sections that fit the quota and KEEP each section's bullets
    const ratio = Math.max(2, Math.ceil(usage / (summarizer.inputQuota * 0.8)));
    const maxChars = Math.floor(text.length / ratio);
    const chunks = splitBySentences(text, maxChars);

    const sections = [];
    for (let i = 0; i < chunks.length; i++) {
        if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
        onDelta?.(
            sections.join("\n\n") + `\n\n[Organizing section ${i + 1} of ${chunks.length}...]`
        );
        const bullets = await summarizer.summarize(chunks[i], { signal });
        sections.push(`Section ${i + 1}\n${bullets}`);
        onDelta?.(sections.join("\n\n"));
    }
    return sections.join("\n\n");
}

function cleanPlainText(str) {
    return str
        .replace(/^#{1,6}\s+/gm, "") // remove literal ## headings
        .replace(/\*\*(.*?)\*\*/g, "$1") // remove **bold** asterisks
        .replace(/\*(.*?)\*/g, "$1") // remove *italic* asterisks
        .trim();
}

async function rewriteSections({ sections, text, systemPrompt, signal, onProgress, onDelta }) {
    const session = await LanguageModel.create({
        initialPrompts: [{ role: "system", content: systemPrompt }],
        monitor: onProgress
            ? (m) => m.addEventListener("downloadprogress", (e) => onProgress(Math.round(e.loaded * 100)))
            : undefined,
    });

    const targetSections =
        sections.length > 0 ? sections : [{ title: "Article", text }];

    const out = [];
    try {
        for (let i = 0; i < targetSections.length; i++) {
            if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
            const { title, text: secText } = targetSections[i];

            onDelta?.(
                out.join("\n\n") + `\n\n[${title} (${i + 1}/${targetSections.length})...]`
            );

            // Keep each prompt under ~2,200 chars so Gemini Nano never hits the low-quality guardrail
            const chunks = splitBySentences(secText, 2200);
            const rewrittenParts = [];

            for (const chunk of chunks) {
                if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
                // Clone a fresh session per chunk so context doesn't overflow on long Wikipedia pages
                const chunkSession = await session.clone({ signal });
                try {
                    const result = await chunkSession.prompt(chunk, { signal });
                    rewrittenParts.push(cleanPlainText(result));
                } finally {
                    chunkSession.destroy();
                }
            }

            out.push(`${title.toUpperCase()}\n${rewrittenParts.join("\n\n")}`);
            onDelta?.(out.join("\n\n"));
        }

        return out.join("\n\n");
    } finally {
        session.destroy();
    }
}

const MODE_PROMPTS = {
    simplify:
        "Rewrite in plain, clear language without losing important facts or technical accuracy.",
    flow:
        "Rewrite using short, predictable sentences and active voice for smooth, dyslexia-friendly reading flow.",
    organize:
        "Reorganize into short, scannable bullet points for ADHD-friendly focus.",
};

export async function adaptPage({
    heading,
    text,
    sections = [],
    imageBlob,
    imageCaption = "",
    mode,
    targetLang = "en",
    signal,
    onProgress,
    onDelta,
}) {
    const sourceLang = await detectLanguage(text, targetLang);
    const monitor = (m) =>
        m.addEventListener("downloadprogress", (e) => onProgress?.(Math.round(e.loaded * 100)));

    // Lane A: Focus / ADHD Mode -> Stable Summarizer API
    if (mode === "organize" && "Summarizer" in self) {
        const opts = {
            type: "key-points",
            format: "plain-text",
            length: "long",
            sharedContext: `Article heading: ${heading}`,
            expectedInputLanguages: [sourceLang],
            outputLanguage: targetLang,
        };
        if ((await Summarizer.availability(opts)) !== "unavailable") {
            const summarizer = await Summarizer.create({ ...opts, monitor });
            try {
                // If we have real <h2> sections, summarize each one under its own title
                if (sections.length > 1) {
                    const out = [];
                    for (let i = 0; i < sections.length; i++) {
                        if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
                        const { title, text: secText } = sections[i];

                        onDelta?.(
                            out.join("\n\n") + `\n\n[${title} (${i + 1}/${sections.length})...]`
                        );

                        const bullets = await summarizeRecursively(
                            summarizer,
                            secText,
                            signal,
                            null
                        );
                        out.push(`${title.toUpperCase()}\n${bullets}`);
                        onDelta?.(out.join("\n\n"));
                    }
                    return { text: out.join("\n\n"), lang: targetLang, engine: "Summarizer API (By Section)" };
                }

                // Fallback for single-section pages
                const result = await summarizeRecursively(summarizer, text, signal, onDelta);
                return { text: result, lang: targetLang, engine: "Summarizer API" };
            } finally {
                summarizer.destroy();
            }
        }
    }

    // Lane B: Simplify Complex Ideas (Full article, heading-by-heading)
    if (mode === "simplify") {
        const result = await rewriteSections({
            sections,
            text,
            signal,
            onProgress,
            onDelta,
            systemPrompt:
                "Rewrite the text in plain, everyday English so it is easy to understand. Keep all key facts and details. Output plain text only with no Markdown symbols like # or *.",
        });
        return { text: result, lang: targetLang, engine: "LanguageModel (Simplify - By Section)" };
    }

    // Lane C: Dyslexia Reading Flow (Full article, heading-by-heading)
    if (mode === "flow") {
        const result = await rewriteSections({
            sections,
            text,
            signal,
            onProgress,
            onDelta,
            systemPrompt:
                "Rewrite the text for a reader with dyslexia. Use short, single-idea sentences, active voice, and short 3-4 line paragraphs. Keep all key facts. Output plain text only with no Markdown symbols like # or *.",
        });
        return { text: result, lang: targetLang, engine: "LanguageModel (Dyslexia Flow - By Section)" };
    }

    // Lane C: Structured Glossary Cards -> LanguageModel + JSON Schema responseConstraint
    if (mode === "glossary") {
        const schema = {
            type: "object",
            properties: {
                glossary: {
                    type: "array",
                    items: {
                        type: "object",
                        properties: {
                            term: { type: "string" },
                            plainDefinition: { type: "string" },
                        },
                        required: ["term", "plainDefinition"],
                    },
                },
            },
            required: ["glossary"],
        };

        const base = await LanguageModel.create({
            initialPrompts: [
                {
                    role: "system",
                    content: "Extract 5 to 8 complex or technical terms and explain each in one simple sentence.",
                },
            ],
            monitor,
        });
        const session = await base.clone({ signal });
        try {
            const raw = await session.prompt(text.slice(0, 3000), {
                signal,
                responseConstraint: schema,
            });
            return { glossary: JSON.parse(raw).glossary, lang: sourceLang, engine: "LanguageModel (JSON Schema)" };
        } finally {
            session.destroy();
            base.destroy();
        }
    }

    // Lane D: Multimodal Visual Explanation or LanguageModel Fallback
    if (mode === "visual") {
        if (!imageBlob) {
            throw new Error("No accessible chart or image found on this page.");
        }
    }
    const useImage = mode === "visual" && Boolean(imageBlob);
    const base = await LanguageModel.create({
        expectedInputs: useImage ? [{ type: "text" }, { type: "image" }] : [{ type: "text" }],
        expectedOutputs: [{ type: "text" }],
        initialPrompts: [
            {
                role: "system",
                content: useImage
                    ? "Explain this chart or image in plain language and connect it to the article context."
                    : MODE_PROMPTS[mode] || MODE_PROMPTS.simplify,
            },
        ],
        monitor,
    });

    const session = await base.clone({ signal });
    try {
        const promptInput = useImage
            ? [
                {
                    role: "user",
                    content: [
                        { type: "text", value: `Article: ${heading}\n\nImage caption: ${imageCaption}\n\nContext:\n${text.slice(0, 1500)}` },
                        { type: "image", value: imageBlob },
                    ],
                },
            ]
            : text.slice(0, 3000);

        const result = await session.prompt(promptInput, { signal });
        if (useImage) {
            return {
                text: cleanPlainText(result),
                lang: targetLang,
                engine: "LanguageModel (Multimodal Vision)",
            };
        }
        return {
            text: result,
            lang: sourceLang,
            engine: "LanguageModel (Fallback)",
        };
    } finally {
        session.destroy();
        base.destroy();
    }
}