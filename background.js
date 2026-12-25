chrome.action.onClicked.addListener(async (tab) => {
    if (!tab.id || !tab.url?.startsWith("http")) return;

    try {
        await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            files: ["content.js"],
        });
    } catch (err) {
        console.error("Failed to inject PagePrism:", err);
    }
});