const targets = await (await fetch("http://127.0.0.1:9222/json/list")).json();
const page = targets.find(t => t.type === "page");

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise(r => ws.onopen = r);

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
          copyButtons: [...document.querySelectorAll('button[aria-label*="Copy"]')].map((b, i) => {
            let p = b;
            const ancestors = [];
            for (let j = 0; j < 6 && p; j++, p = p.parentElement) {
              ancestors.push({
                tag: p.tagName,
                testId: p.getAttribute('data-testid'),
                role: p.getAttribute('data-message-author-role'),
                text: (p.innerText || '').slice(0, 250),
                className: String(p.className).slice(0, 150)
              });
            }
            return { index: i, button: b.outerHTML, ancestors };
          }),
          turns: [...document.querySelectorAll('[data-testid*="conversation-turn"]')].map(e => ({
            testId: e.getAttribute('data-testid'),
            text: e.innerText.slice(0, 500)
          }))
        })`
    });

    console.log(JSON.stringify(JSON.parse(r.result.value), null, 2));
} finally {
    ws.close();
}
