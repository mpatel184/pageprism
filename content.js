(async () => {
    const HOST_ID = "pageprism-floating-host";

    // Toggle visibility if PagePrism is already injected on this tab
    const existing = document.getElementById(HOST_ID);
    if (existing) {
        existing.style.display = existing.style.display === "none" ? "block" : "none";
        return;
    }

    // Dynamically load your existing ai-router.js
    const { adaptPage, checkCapabilities } = await import(
        chrome.runtime.getURL("ai-router.js")
    );

    // 1. Create isolated Shadow DOM host so page CSS cannot break our UI
    const host = document.createElement("div");
    host.id = HOST_ID;
    host.style.cssText = "position: fixed; top: 16px; right: 16px; z-index: 2147483647;";
    document.documentElement.appendChild(host);

    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = `
    <style>
      .bar {
        font-family: system-ui, sans-serif;
        background: #0f172a;
        color: #f8fafc;
        border: 1px solid #334155;
        border-radius: 12px;
        padding: 10px 12px;
        box-shadow: 0 10px 30px rgba(0, 0, 0, 0.35);
        width: 360px;
        max-width: 92vw;
      }
      .top { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; }
      .title { font-size: 13px; font-weight: 700; color: #93c5fd; }
      .close { background: none; border: none; color: #94a3b8; font-size: 16px; cursor: pointer; padding: 0 4px; }
      .row { display: flex; gap: 6px; flex-wrap: wrap; }
      select, button {
        padding: 6px 9px;
        border-radius: 8px;
        border: 1px solid #334155;
        background: #1e293b;
        color: #f8fafc;
        font-size: 12px;
      }
      select { flex: 1; }
      button { cursor: pointer; font-weight: 600; }
      #runBtn { background: #2563eb; border-color: #2563eb; }
      #stopBtn { background: #dc2626; border-color: #dc2626; display: none; }
      #restoreBtn { background: #475569; border-color: #475569; display: none; }
      #status { font-size: 11px; color: #94a3b8; margin-top: 8px; }
      #overlay {
        display: none;
        margin-top: 10px;
        max-height: 55vh;
        overflow-y: auto;
        background: #1e293b;
        border-radius: 8px;
        padding: 10px;
        font-size: 13px;
        line-height: 1.5;
        white-space: pre-wrap;
      }
      .card { background: #0f172a; border: 1px solid #334155; border-radius: 8px; padding: 8px; margin-bottom: 8px; }
      .card strong { display: block; color: #93c5fd; margin-bottom: 3px; }
      .preview-img {
        display: block;
        width: 100%;
        max-height: 160px;
        object-fit: contain;
        background: #0f172a;
        border: 1px solid #334155;
        border-radius: 6px;
        margin-bottom: 10px;
      }
    </style>
    <div class="bar">
      <div class="top">
        <span class="title">PagePrism</span>
        <button class="close" id="closeBtn" title="Hide">×</button>
      </div>
      <div class="row">
        <select id="modeSelect">
          <option value="organize">ADHD Focus (In-Page)</option>
          <option value="simplify">Simplify (In-Page)</option>
          <option value="flow">Dyslexia Flow (In-Page)</option>
          <option value="glossary">Glossary Cards</option>
          <option value="visual">Explain Chart/Image</option>
        </select>
        <button id="runBtn">Adapt</button>
        <button id="stopBtn">Stop</button>
        <button id="restoreBtn">Restore</button>
      </div>
      <div id="status">Checking Chrome AI...</div>
      <div id="overlay"></div>
    </div>
  `;

    const modeSelect = shadow.getElementById("modeSelect");
    const runBtn = shadow.getElementById("runBtn");
    const stopBtn = shadow.getElementById("stopBtn");
    const restoreBtn = shadow.getElementById("restoreBtn");
    const closeBtn = shadow.getElementById("closeBtn");
    const statusEl = shadow.getElementById("status");
    const overlayEl = shadow.getElementById("overlay");

    let controller = null;
    let originalBackup = null;

    // Show local API status on load
    const caps = await checkCapabilities();
    statusEl.textContent = Object.entries(caps)
        .map(([k, v]) => `${k}: ${v}`)
        .join(" | ");

    function getArticleRoot() {
        return document.querySelector("article, main, [role='main']") || document.body;
    }

    function extractPage() {
        const root = originalBackup ? originalBackup.root : getArticleRoot();
        const heading =
            document.querySelector("h1")?.innerText?.trim() || document.title || "Untitled Page";

        const clone = root.cloneNode(true);
        clone
            .querySelectorAll(
                "script, style, nav, header, footer, aside, iframe, noscript, .reflist, .navbox, .mw-references-wrap, .sidebar, .hatnote"
            )
            .forEach((el) => el.remove());

        const STOP_HEADINGS = /^(see also|references|external links|notes|further reading|bibliography)$/i;
        const sections = [];
        let current = { title: "Overview", items: [] };

        for (const el of clone.querySelectorAll("p, li, h2, h3")) {
            const txt = el.innerText
                .replace(/\[\d+\]/g, "")
                .replace(/\[edit\]/gi, "")
                .trim();

            if (!txt) continue;

            if (el.tagName === "H2") {
                if (STOP_HEADINGS.test(txt)) break;
                if (current.items.length) sections.push(current);
                current = { title: txt, items: [] };
                continue;
            }

            if (el.tagName === "H3" || txt.length > 25) {
                current.items.push(txt);
            }
        }
        if (current.items.length) sections.push(current);

        const cleanSections = sections
            .map((s) => ({ title: s.title, text: s.items.join("\n\n") }))
            .filter((s) => s.text.length > 40);

        const text = cleanSections.map((s) => `${s.title}\n${s.text}`).join("\n\n");

        let imageUrl = null;
        const media = Array.from(root.querySelectorAll("img"))
            .map((el) => ({ el, rect: el.getBoundingClientRect() }))
            .filter(({ el, rect }) => el.src && rect.width >= 150 && rect.height >= 100)
            .sort((a, b) => b.rect.width * b.rect.height - a.rect.width * a.rect.height)[0];

        if (media) {
            imageUrl = media.el.src;
        }

        return { root, heading, text, sections: cleanSections, imageUrl };
    }

    function injectReaderStyles() {
        if (document.getElementById("pageprism-reader-styles")) return;
        const style = document.createElement("style");
        style.id = "pageprism-reader-styles";
        style.textContent = `
      #pageprism-adapted-content {
        max-width: 68ch;
        margin: 28px auto;
        padding: 32px 36px;
        border-radius: 14px;
        background: #ffffff;
        color: #0f172a;
        font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
        font-size: 18px;
        line-height: 1.75;
        text-align: left;
        box-shadow: 0 4px 24px rgba(15, 23, 42, 0.08);
        border: 1px solid #e2e8f0;
      }
      #pageprism-adapted-content h2 {
        font-size: 1.25em;
        font-weight: 700;
        color: #1e3a8a;
        margin: 1.6em 0 0.6em;
        padding-left: 12px;
        border-left: 4px solid #3b82f6;
        letter-spacing: 0.02em;
      }
      #pageprism-adapted-content h2:first-child {
        margin-top: 0;
      }
      #pageprism-adapted-content p {
        margin: 0 0 1em;
      }
      #pageprism-adapted-content ul {
        margin: 0 0 1.2em;
        padding-left: 1.35em;
      }
      #pageprism-adapted-content li {
        margin-bottom: 0.55em;
      }
      #pageprism-adapted-content .pp-progress {
        display: inline-block;
        margin-top: 12px;
        padding: 6px 12px;
        border-radius: 999px;
        background: #eff6ff;
        color: #1d4ed8;
        font-size: 13px;
        font-weight: 600;
      }
      /* Dyslexia Flow: warm low-glare background + wider letter/word/line spacing */
      #pageprism-adapted-content.pp-flow {
        background: #fdfbf7;
        color: #1e293b;
        max-width: 60ch;
        font-family: Verdana, "Segoe UI", Arial, sans-serif;
        font-size: 19px;
        line-height: 1.95;
        letter-spacing: 0.04em;
        word-spacing: 0.14em;
        border-color: #e7e5e4;
      }
      #pageprism-adapted-content.pp-flow h2 {
        color: #1e293b;
        border-left-color: #d97706;
      }
      /* ADHD Focus: tighter scannable rhythm */
      #pageprism-adapted-content.pp-organize li {
        margin-bottom: 0.7em;
      }
    `;
        document.head.appendChild(style);
    }

    function renderFormattedContent(container, rawText) {
        container.textContent = "";
        const lines = rawText.split("\n");
        let currentList = null;

        const flushList = () => {
            if (currentList) {
                container.appendChild(currentList);
                currentList = null;
            }
        };

        for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line) {
                flushList();
                continue;
            }

            // Streaming progress pill e.g. [History (3/9)...]
            if (/^\[.+\.\.\.\]$/.test(line)) {
                flushList();
                const badge = document.createElement("div");
                badge.className = "pp-progress";
                badge.textContent = line.slice(1, -1);
                container.appendChild(badge);
                continue;
            }

            // Bullet item (- or *)
            if (/^[-*•]\s+/.test(line)) {
                if (!currentList) currentList = document.createElement("ul");
                const li = document.createElement("li");
                li.textContent = line.replace(/^[-*•]\s+/, "");
                currentList.appendChild(li);
                continue;
            }

            // ALL-CAPS section heading (e.g. OVERVIEW, GOVERNMENT AND POLITICS)
            if (line.length <= 60 && line === line.toUpperCase() && /[A-Z]/.test(line)) {
                flushList();
                const h2 = document.createElement("h2");
                // Convert ALL CAPS to Title Case for easier reading
                h2.textContent = line
                    .toLowerCase()
                    .replace(/\b\w/g, (c) => c.toUpperCase());
                container.appendChild(h2);
                continue;
            }

            // Standard paragraph
            flushList();
            const p = document.createElement("p");
            p.textContent = line;
            container.appendChild(p);
        }

        flushList();
    }

    function ensureInPageContainer(root, mode, lang = "en") {
        injectReaderStyles();
        if (!originalBackup) {
            originalBackup = { root, nodes: Array.from(root.childNodes) };
        }
        let wrapper = root.querySelector("#pageprism-adapted-content");
        if (!wrapper) {
            wrapper = document.createElement("div");
            wrapper.id = "pageprism-adapted-content";
            root.replaceChildren(wrapper);
        }
        wrapper.className = `pp-${mode}`;
        wrapper.setAttribute("lang", lang);
        return wrapper;
    }

    function renderGlossary(items) {
        overlayEl.style.display = "block";
        overlayEl.textContent = "";
        for (const { term, plainDefinition } of items) {
            const card = document.createElement("div");
            card.className = "card";
            const title = document.createElement("strong");
            title.textContent = term;
            const def = document.createElement("span");
            def.textContent = plainDefinition;
            card.append(title, def);
            overlayEl.append(card);
        }
    }

    let cancelImagePick = null;

    function pickImageOnPage(root) {
        return new Promise((resolve, reject) => {
            const imgs = Array.from(root.querySelectorAll("img")).filter((el) => {
                const rect = el.getBoundingClientRect();
                return el.src && rect.width >= 100 && rect.height >= 80;
            });

            if (!imgs.length) {
                reject(new Error("No large images found on this page."));
                return;
            }

            const savedStyles = new Map();
            for (const img of imgs) {
                savedStyles.set(img, {
                    outline: img.style.outline,
                    outlineOffset: img.style.outlineOffset,
                    cursor: img.style.cursor,
                });
                img.style.outline = "3px dashed #3b82f6";
                img.style.outlineOffset = "3px";
                img.style.cursor = "crosshair";
            }

            function cleanup() {
                for (const [img, st] of savedStyles.entries()) {
                    img.style.outline = st.outline;
                    img.style.outlineOffset = st.outlineOffset;
                    img.style.cursor = st.cursor;
                }
                document.removeEventListener("click", onDocClick, true);
                cancelImagePick = null;
            }

            function onDocClick(e) {
                // Let clicks inside our floating PagePrism bar work normally (e.g. Stop / Close)
                if (host.contains(e.target)) return;

                const clickedImg = imgs.find((img) => img === e.target || img.contains(e.target));
                if (!clickedImg) return;

                // Prevent Wikipedia <a> links around images from opening a new page
                e.preventDefault();
                e.stopPropagation();
                cleanup();
                const caption =
                    clickedImg.closest("figure")?.querySelector("figcaption")?.innerText?.trim() ||
                    clickedImg.alt ||
                    "";
                resolve({ src: clickedImg.src, caption });
            }

            cancelImagePick = () => {
                cleanup();
                reject(new DOMException("Aborted", "AbortError"));
            };

            // Use capture phase so we intercept the click before any parent <a> tag
            document.addEventListener("click", onDocClick, true);
        });
    }

    runBtn.addEventListener("click", async () => {
        controller?.abort();
        controller = new AbortController();

        const mode = modeSelect.value;
        const isInPageMode = mode === "organize" || mode === "simplify" || mode === "flow";

        runBtn.disabled = true;
        stopBtn.style.display = "inline-block";
        overlayEl.style.display = "none";
        statusEl.textContent = "Reading page...";

        try {
            // Restore original DOM first if user switches between two in-page modes
            if (originalBackup) {
                originalBackup.root.replaceChildren(...originalBackup.nodes);
                originalBackup = null;
            }

            const page = extractPage();
            console.log("PagePrism sections:", page.sections?.length, page.sections?.map((s) => s.title));
            if (!page.text) throw new Error("No readable text found on this page.");

            let selectedImageUrl = null;
            let selectedImageCaption = "";
            let imageBlob = null;

            if (mode === "visual") {
                statusEl.textContent = "Click any highlighted image on the page...";
                const picked = await pickImageOnPage(page.root);
                selectedImageUrl = picked.src;
                selectedImageCaption = picked.caption;
                statusEl.textContent = "Loading selected image...";

                const resp = await fetch(selectedImageUrl);
                if (!resp.ok) throw new Error("Could not fetch the selected image.");
                imageBlob = await resp.blob();
            }

            statusEl.textContent = "Running on-device AI...";
            const inPageEl = isInPageMode ? ensureInPageContainer(page.root, mode) : null;
            if (inPageEl) {
                inPageEl.textContent = "Adapting page...";
                restoreBtn.style.display = "inline-block";
            }

            const res = await adaptPage({
                heading: page.heading,
                text: page.text,
                sections: page.sections,
                imageBlob,
                imageCaption: selectedImageCaption,
                mode,
                signal: controller.signal,
                onProgress: (pct) => (statusEl.textContent = `Downloading Gemini Nano: ${pct}%`),
                onDelta: (partial) => {
                    if (inPageEl) renderFormattedContent(inPageEl, partial);
                },
            });

            statusEl.textContent = `Done via ${res.engine} (100% offline)`;

            if (res.glossary) {
                renderGlossary(res.glossary);
            } else if (isInPageMode && inPageEl) {
                inPageEl.setAttribute("lang", res.lang || "en");
                renderFormattedContent(inPageEl, res.text);
            } else {
                overlayEl.style.display = "block";
                overlayEl.setAttribute("lang", res.lang || "en");
                overlayEl.textContent = "";

                if (mode === "visual" && selectedImageUrl) {
                    const img = document.createElement("img");
                    img.src = selectedImageUrl;
                    img.alt = "Analyzed page image";
                    img.className = "preview-img";
                    overlayEl.append(img);
                }

                const desc = document.createElement("div");
                desc.textContent = res.text;
                overlayEl.append(desc);
            }
        } catch (err) {
            if (err.name === "AbortError") {
                statusEl.textContent = "Stopped.";
            } else {
                statusEl.textContent = `Error: ${err.message}`;
            }
        } finally {
            runBtn.disabled = false;
            stopBtn.style.display = "none";
        }
    });

    stopBtn.addEventListener("click", () => {
        cancelImagePick?.();
        controller?.abort();
    });

    restoreBtn.addEventListener("click", () => {
        if (originalBackup) {
            originalBackup.root.replaceChildren(...originalBackup.nodes);
            originalBackup = null;
        }
        restoreBtn.style.display = "none";
        statusEl.textContent = "Original page restored.";
    });

    closeBtn.addEventListener("click", () => {
        host.style.display = "none";
    });
})();