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
            const buttons = [...document.querySelectorAll(
                'button[aria-label="Copy response"]'
            )];

            const b = buttons.at(-1);
            const li = b?.closest('li');

            return {
                url: location.href,
                responseCount: buttons.length,
                responseText: li?.innerText || null,
                button: b ? {
                    html: b.outerHTML,
                    visible: !!(b.offsetWidth || b.offsetHeight),
                    rect: (() => {
                        const r = b.getBoundingClientRect();
                        return {x:r.x,y:r.y,width:r.width,height:r.height};
                    })()
                } : null
            };
        })())`
    });

    console.log(JSON.stringify(JSON.parse(r.result.value), null, 2));
} finally {
    ws.close();
}
