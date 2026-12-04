const targets = await (await fetch("http://127.0.0.1:9222/json/list")).json();
const page = targets.find(t => t.type === "page" && t.url.includes("chatgpt.com"));

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise(r => ws.onopen = r);

let id = 0;
const pending = new Map();

ws.onmessage = e => {
    const m = JSON.parse(e.data);
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    m.error ? p.reject(m.error) : p.resolve(m.result);
};

function send(method, params = {}) {
    const requestId = ++id;
    return new Promise((resolve, reject) => {
        pending.set(requestId, { resolve, reject });
        ws.send(JSON.stringify({ id: requestId, method, params }));
    });
}

try {
    const r = await send("Runtime.evaluate", {
        returnByValue: true,
        expression: `JSON.stringify((() => {
            const buttons = [
                ...document.querySelectorAll('button[aria-label="Copy response"]')
            ];

            const item = buttons.at(-1)?.closest('li');
            if (!item) return { error: "No assistant message found" };

            const root = item.querySelector(
                '[data-message-content], .markdown, [class*="markdown"]'
            ) || item;

            return {
                messageHTML: root.outerHTML.slice(0, 16000),
                elements: [...root.querySelectorAll(
                    'p,h1,h2,h3,h4,pre,code,ul,ol,li,strong,em,a,blockquote,table'
                )].map(e => ({
                    tag: e.tagName,
                    class: String(e.className).slice(0, 100),
                    language: e.getAttribute('data-language'),
                    text: e.innerText.slice(0, 300),
                    html: e.outerHTML.slice(0, 500)
                }))
            };
        })())`
    });

    console.log(JSON.stringify(JSON.parse(r.result.value), null, 2));
} finally {
    ws.close();
}
