const targets = await (await fetch("http://127.0.0.1:9222/json/list")).json();
const page = targets.find(t => t.type === "page");

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
});

let id = 0;
const pending = new Map();

ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (!m.id || !pending.has(m.id)) return;
    const p = pending.get(m.id);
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
        expression: `JSON.stringify({
          composer: [...document.querySelectorAll('textarea,[contenteditable="true"]')].map(e => ({
            tag: e.tagName,
            placeholder: e.getAttribute('placeholder'),
            disabled: e.disabled,
            outerHTML: e.outerHTML.slice(0, 500)
          })),
          main: [...document.querySelectorAll('main')].map(e => ({
            text: e.innerText.slice(0, 1000)
          })),
          responseElements: [...document.querySelectorAll('[data-message-author-role],article,[role="article"]')]
            .map(e => ({
              role: e.getAttribute('data-message-author-role'),
              text: e.innerText.slice(0, 300)
            })).slice(-10)
        })`
    });

    console.log(JSON.stringify(JSON.parse(r.result.value), null, 2));
} finally {
    ws.close();
}
