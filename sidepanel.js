import { adaptPage, checkCapabilities } from "./ai-router.js";

const applyBtn = document.getElementById("applyBtn");
const restoreBtn = document.getElementById("restoreBtn");
const statusEl = document.getElementById("status");
const outputEl = document.getElementById("output");
const modeSelect = document.getElementById("modeSelect");
const runBtn = document.getElementById("runBtn");
const stopBtn = document.getElementById("stopBtn");

let controller = null;
let lastResult = null;
let lastTabId = null;

async function init() {
    const caps = await checkCapabilities();
    statusEl.textContent = Object.entries(caps)
        .map(([k, v]) => `${k}: ${v}`)
        .join(" | ");
}

function renderGlossary(items) {
    outputEl.textContent = "";
    for (const { term, plainDefinition } of items) {
        const card = document.createElement("div");
        card.className = "card";
        const title = document.createElement("strong");
        title.textContent = term;
        const def = document.createElement("span");
        def.textContent = plainDefinition;
        card.append(title, def);
        outputEl.append(card);
    }
}

runBtn.addEventListener("click", async () => {
    controller?.abort();
    controller = new AbortController();

    runBtn.disabled = true;
    stopBtn.style.display = "inline-block";
    outputEl.textContent = "Extracting page content...";

    try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        const [{ result: page }] = await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            files: ["content.js"],
        });

        if (!page?.text) throw new Error("No readable text found on this page.");

        let imageBlob = null;
        if (page.imageDataUrl) {
            imageBlob = await (await fetch(page.imageDataUrl)).blob();
        }

        outputEl.textContent = "Running on-device AI...";
        const res = await adaptPage({
            heading: page.heading,
            text: page.text,
            imageBlob,
            mode: modeSelect.value,
            signal: controller.signal,
            onProgress: (pct) => (statusEl.textContent = `Downloading Gemini Nano: ${pct}%`),
            onDelta: (partial) => (outputEl.textContent = partial),
        });

        outputEl.setAttribute("lang", res.lang || "en");
        statusEl.textContent = `Done via ${res.engine} (100% offline)`;
        lastTabId = tab.id;
        lastResult = res.text ? { text: res.text, lang: res.lang || "en" } : null;
        applyBtn.disabled = !lastResult;

        if (res.glossary) {
            renderGlossary(res.glossary);
        } else {
            outputEl.textContent = res.text;
        }
    } catch (err) {
        if (err.name === "AbortError") {
            statusEl.textContent = "Stopped.";
        } else {
            statusEl.textContent = "Error";
            outputEl.textContent = err.message;
        }
    } finally {
        runBtn.disabled = false;
        stopBtn.style.display = "none";
    }
});

stopBtn.addEventListener("click", () => controller?.abort());
applyBtn.addEventListener("click", async () => {
    if (!lastResult || !lastTabId) return;

    await chrome.scripting.executeScript({
        target: { tabId: lastTabId },
        args: [lastResult.text, lastResult.lang],
        func: (adaptedText, lang) => {
            const root =
                document.querySelector("article, main, [role='main']") || document.body;

            // Save the original DOM once so repeated applies never lose the original page
            if (!window.__pageprismBackup) {
                window.__pageprismBackup = { root, nodes: Array.from(root.childNodes) };
            }

            const wrapper = document.createElement("div");
            wrapper.setAttribute("lang", lang);
            wrapper.style.cssText =
                "max-width: 72ch; margin: 24px auto; padding: 24px; line-height: 1.75; font-size: 18px; white-space: pre-wrap; font-family: system-ui, sans-serif;";
            wrapper.textContent = adaptedText;

            root.replaceChildren(wrapper);
        },
    });

    restoreBtn.style.display = "inline-block";
    statusEl.textContent = "Applied to page (click Restore Original anytime)";
});

restoreBtn.addEventListener("click", async () => {
    if (!lastTabId) return;

    await chrome.scripting.executeScript({
        target: { tabId: lastTabId },
        func: () => {
            if (window.__pageprismBackup) {
                const { root, nodes } = window.__pageprismBackup;
                root.replaceChildren(...nodes);
                delete window.__pageprismBackup;
            }
        },
    });

    restoreBtn.style.display = "none";
    statusEl.textContent = "Original page restored.";
});

init();