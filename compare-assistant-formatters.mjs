import fs from "node:fs/promises";

const directory = "D:\\ai-cli";
const formatterPath = directory + "\\assistant-copy-formatter.mjs";

const formatterSource = await fs.readFile(formatterPath, "utf8");
const encoded = Buffer.from(formatterSource).toString("base64");

const targets = await (await fetch(
    "http://127.0.0.1:9222/json/list"
)).json();

const page = targets.find(
    t => t.type === "page" && t.url.includes("chatgpt.com")
);

if (!page) throw new Error("ChatGPT tab not found.");

const ws = new WebSocket(page.webSocketDebuggerUrl);

await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
});

let id = 0;
const pending = new Map();

ws.onmessage = event => {
    const message = JSON.parse(event.data);
    const request = pending.get(message.id);

    if (!request) return;

    pending.delete(message.id);

    if (message.error) request.reject(message.error);
    else request.resolve(message.result);
};

function send(method, params = {}) {
    const requestId = ++id;

    return new Promise((resolve, reject) => {
        pending.set(requestId, { resolve, reject });

        ws.send(JSON.stringify({
            id: requestId,
            method,
            params
        }));
    });
}

try {
    const expression = `(async () => {
        const formatter = await import(
            "data:text/javascript;base64,${encoded}"
        );

        const resources = performance
            .getEntriesByType("resource")
            .map(x => x.name);

        const frameUrl =
            resources.find(x =>
                x.includes("frame-support") &&
                x.includes(".js")
            ) ||
            "https://chatgpt.com/unauth-mweb/assets/frame-support-Vr-7jxY-.js";

        console.log("Frame module:", frameUrl);

        const frame = await import(frameUrl);

        const copyUrl = new URL(
            "assistant-copy-text-CLW1DN2u.js",
            frameUrl
        ).href;

        const copyModule = await import(copyUrl);

        const messages = [
            ...document.querySelectorAll(
                '[data-message-role="assistant"]'
            )
        ];

        if (!messages.length) {
            throw new Error("No assistant messages found.");
        }

        const message = messages[messages.length - 1];

        const root =
            message.querySelector("[data-assistant-markdown]") ||
            message;

        const fallback = frame.p(root);
        const snapshot = frame._(root);

        const originalResult =
            await copyModule.formatAssistantCopySnapshot(
                snapshot,
                fallback
            );

        let original;

        if (typeof originalResult === "string") {
            original = originalResult;
        } else {
            original = await originalResult["text/plain"];
        }

        const custom = formatter.formatMarkdown(root);

        let firstDifference = -1;

        const maxLength = Math.max(
            original.length,
            custom.length
        );

        for (let i = 0; i < maxLength; i++) {
            if (original[i] !== custom[i]) {
                firstDifference = i;
                break;
            }
        }

        return JSON.stringify({
            page: location.href,
            messageId: message.id || null,
            messageCount: messages.length,
            originalLength: original.length,
            customLength: custom.length,
            identical: original === custom,
            firstDifference,
            original,
            custom
        });
    })()`;

    const result = await send("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true
    });

    if (result.exceptionDetails) {
        throw new Error(
            result.exceptionDetails.exception?.description ||
            result.exceptionDetails.text
        );
    }

    const output = JSON.parse(result.result.value);

    await fs.writeFile(
        directory + "\\builtin-output.md",
        output.original,
        "utf8"
    );

    await fs.writeFile(
        directory + "\\custom-output.md",
        output.custom,
        "utf8"
    );

    const report = [
        "CHATGPT FORMATTER COMPARISON",
        "============================",
        "",
        "Message ID: " + output.messageId,
        "Messages found: " + output.messageCount,
        "Built-in length: " + output.originalLength,
        "Custom length: " + output.customLength,
        "Identical: " + output.identical,
        "First difference: " + output.firstDifference,
        "",
        "Built-in output: builtin-output.md",
        "Custom output: custom-output.md"
    ].join("\n");

    await fs.writeFile(
        directory + "\\comparison-report.txt",
        report,
        "utf8"
    );

    console.log(report);

} finally {
    ws.close();
}