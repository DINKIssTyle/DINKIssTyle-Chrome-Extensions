// background.js (MV3 service worker)
// - "Article View" toolbar action & context menu
// - Extract article content and open reader window

const MENU_ID = "article_view";

chrome.runtime.onInstalled.addListener(() => {
    // Allow content scripts to write to session storage
    if (chrome.storage && chrome.storage.session && chrome.storage.session.setAccessLevel) {
        chrome.storage.session.setAccessLevel({ accessLevel: "TRUSTED_AND_UNTRUSTED_CONTEXTS" });
    }

    chrome.contextMenus.removeAll(() => {
        chrome.contextMenus.create({
            id: MENU_ID,
            title: "Article View",
            contexts: ["all"]
        });
    });
});

async function openArticleView(tab) {
    if (!tab || !tab.id) return;

    try {
        let response;
        try {
            response = await chrome.tabs.sendMessage(tab.id, { action: "extractArticle" });
        } catch (msgError) {
            // Content script not loaded yet; inject it and retry
            try {
                await chrome.scripting.executeScript({
                    target: { tabId: tab.id },
                    files: ["content.js"]
                });
            } catch (injectError) {
                console.log("[Article View] Script injection skipped:", injectError.message);
                return;
            }
            await new Promise(resolve => setTimeout(resolve, 100));
            response = await chrome.tabs.sendMessage(tab.id, { action: "extractArticle" });
        }

        if (!response || !response.success) {
            console.log("[Article View] Extraction failed:", response?.error);
            return;
        }

        // Store the extracted content
        await chrome.storage.session.set({ articleData: response });

        // Open reader window centered on screen
        const readerUrl = chrome.runtime.getURL("reader.html");
        const width = 800;
        const height = 900;

        // Get display info to center the window
        const displays = await chrome.system.display.getInfo();
        const primaryDisplay = displays.find(d => d.isPrimary) || displays[0];
        const screenWidth = primaryDisplay.workArea.width;
        const screenHeight = primaryDisplay.workArea.height;
        const screenLeft = primaryDisplay.workArea.left;
        const screenTop = primaryDisplay.workArea.top;

        const left = Math.round(screenLeft + (screenWidth - width) / 2);
        const top = Math.round(screenTop + (screenHeight - height) / 2);

        chrome.windows.create({
            url: readerUrl,
            type: "popup",
            width: width,
            height: height,
            left: left,
            top: top
        });
    } catch (e) {
        console.error("[Article View] Error:", e);
    }
}

chrome.action.onClicked.addListener((tab) => {
    openArticleView(tab);
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId !== MENU_ID) return;
    openArticleView(tab);
});
