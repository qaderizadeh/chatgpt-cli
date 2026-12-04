const response = await fetch("http://127.0.0.1:9222/json/list");
const targets = await response.json();

const page = targets.find(t => t.type === "page");

if (!page) {
    throw new Error("No browser page found");
}

console.log("Page:", page.url);
console.log("Title:", page.title);

const ws = new WebSocket(page.webSocketDebuggerUrl);

await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
});

let nextId = 1;

function send(method, params = {}) {
    const id = nextId++;

    return new Promise((resolve, reject) => {
        const handler = event => {
            const msg = JSON.parse(event.data);

            if (msg.id !== id) return;

            ws.removeEventListener("message", handler);

            if (msg.error) reject(msg.error);
            else resolve(msg.result);
        };

        ws.addEventListener("message", handler);
        ws.send(JSON.stringify({ id, method, params }));
    });
}

const result = await send("Runtime.evaluate", {
    expression: "JSON.stringify({url: location.href, title: document.title})",
    returnByValue: true
});

console.log("\n=== CDP EVALUATION ===");
console.log(result.result.value);

ws.close();
