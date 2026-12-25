(() => {
    const heading =
        document.querySelector("h1")?.innerText?.trim() || document.title || "Untitled Page";

    // 1. Prefer semantic article containers before falling back to body
    const root =
        document.querySelector("article, main, [role='main']") || document.body;

    // 2. Clone the DOM so we can strip clutter without altering the live webpage
    const clone = root.cloneNode(true);
    clone
        .querySelectorAll(
            "script, style, nav, header, footer, aside, iframe, noscript, .reflist, .navbox, .mw-references-wrap, .sidebar, .hatnote"
        )
        .forEach((el) => el.remove());

    // 3. Extract readable text blocks
    const paragraphs = Array.from(clone.querySelectorAll("p, li, h2, h3"))
        .map((el) => el.innerText.trim())
        .filter((t) => t.length > 25);

    const text = (paragraphs.length ? paragraphs.join("\n\n") : clone.innerText)
        .replace(/\[\d+\]/g, "")
        .replace(/\s+\n/g, "\n")
        .trim();

    // 4. Capture the largest visible image/canvas for the multimodal lane
    let imageDataUrl = null;
    const media = Array.from(root.querySelectorAll("img, canvas"))
        .map((el) => ({ el, rect: el.getBoundingClientRect() }))
        .filter(({ rect }) => rect.width >= 150 && rect.height >= 100)
        .sort((a, b) => b.rect.width * b.rect.height - a.rect.width * a.rect.height)[0];

    if (media) {
        try {
            const canvas = document.createElement("canvas");
            const w = Math.min(media.rect.width, 800);
            const h = Math.round((w / media.rect.width) * media.rect.height);
            canvas.width = w;
            canvas.height = h;
            canvas.getContext("2d").drawImage(media.el, 0, 0, w, h);
            imageDataUrl = canvas.toDataURL("image/jpeg", 0.8);
        } catch {
            imageDataUrl = null;
        }
    }

    return { heading, text, imageDataUrl, url: location.href };
})();