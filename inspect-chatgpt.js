const targets = await (await fetch("http://127.0.0.1:9222/json/list")).json();
const page = targets.find(t => t.type === "page");

if (!page) throw new Error("No Edge page found");

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
});

let nextId = 0;
const pending = new Map();

ws.onmessage = event => {
    const msg = JSON.parse(event.data);
    if (!msg.id) return;

    const p = pending.get(msg.id);
    if (!p) return;

    pending.delete(msg.id);
    msg.error ? p.reject(msg.error) : p.resolve(msg.result);
};

function send(method, params = {}) {
    const id = ++nextId;
    return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
    });
}

try {
    await send("Page.enable");
    await send("Runtime.enable");

    console.log("Navigating to ChatGPT...");
    await send("Page.navigate", { url: "https://chatgpt.com/" });

    let ready = false;

    for (let i = 0; i < 120; i++) {
        await new Promise(r => setTimeout(r, 500));

        try {
            const r = await send("Runtime.evaluate", {
                expression: "document.readyState === 'complete' && location.hostname === 'chatgpt.com'",
                returnByValue: true
            });

            if (r.result.value) {
                ready = true;
                break;
            }
        } catch {}
    }

    if (!ready) throw new Error("ChatGPT did not finish loading");

    await new Promise(r => setTimeout(r, 3000));

    const result = await send("Runtime.evaluate", {
        expression: `JSON.stringify({
            url: location.href,
            title: document.title,
            inputs: [...document.querySelectorAll('textarea,input,[contenteditable="true"],[role="textbox"]')]
                .map(e => ({
                    tag: e.tagName,
                    role: e.getAttribute('role'),
                    placeholder: e.getAttribute('placeholder'),
                    ariaLabel: e.getAttribute('aria-label'),
                    testId: e.getAttribute('data-testid')
                })),
            buttons: [...document.querySelectorAll('button')]
                .map(e => ({
                    text: (e.innerText || '').trim().slice(0, 60),
                    ariaLabel: e.getAttribute('aria-label'),
                    title: e.getAttribute('title'),
                    testId: e.getAttribute('data-testid')
                }))
                .filter(b => b.text || b.ariaLabel || b.title || b.testId)
                .slice(-35)
        })`,
        returnByValue: true
    });

    console.log("\n=== CHATGPT INTERFACE ===");
    console.log(JSON.stringify(JSON.parse(result.result.value), null, 2));
} finally {
    ws.close();
}
