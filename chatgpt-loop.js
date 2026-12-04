import readline from "node:readline";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";

const CDP = "http://127.0.0.1:9222";
const sleep = ms => new Promise(r => setTimeout(r, ms));

process.stdout.setDefaultEncoding("utf8");

const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: true
});

let stopped = false;

rl.on("SIGINT", () => {
    stopped = true;
    console.log("\nStopping...");
    rl.close();
});

function ask(prompt) {
    return new Promise(resolve => {
        if (stopped) return resolve(null);
        rl.question(prompt, resolve);
    });
}

function powershell(command) {
    command = "[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false); $OutputEncoding = [Console]::OutputEncoding; " + command;

    const result = spawnSync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", command],
        { encoding: "utf8", timeout: 10000 }
    );

    if (result.error) throw result.error;
    if (result.status !== 0)
        throw new Error(result.stderr || "PowerShell failed");

    return result.stdout.replace(/\r?\n$/, "");
}

// Connect to Edge automatically, reusing an existing CDP session.

const CDP_TIMEOUT = 30000;

async function getTargets() {
    try {
        const response = await fetch(`${CDP}/json/list`);

        if (!response.ok) return null;

        return await response.json();
    } catch {
        return null;
    }
}

function findChatGPTPage(targets) {
    return targets?.find(t => {
        if (t.type !== "page" || !t.url) return false;

        try {
            return new URL(t.url).hostname === "chatgpt.com";
        } catch {
            return false;
        }
    });
}

async function waitForCDP() {
    const started = Date.now();

    while (Date.now() - started < CDP_TIMEOUT) {
        const targets = await getTargets();

        if (targets) return targets;

        await sleep(500);
    }

    throw new Error(
        "Edge CDP did not become available within 30 seconds."
    );
}

let targets = await getTargets();

if (!targets) {
    console.log("[Starting Microsoft Edge InPrivate...]");

    const profile = "D:\\ai-cli\\edge-cdp-profile";

    const command = `
        $candidates = @(
            "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
            "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
            "$env:LOCALAPPDATA/Microsoft/Edge/Application/msedge.exe"
        )

        $edge = $candidates |
            Where-Object { Test-Path $_ } |
            Select-Object -First 1

        if (!$edge) {
            throw "Microsoft Edge executable not found."
        }

        Start-Process -FilePath $edge -ArgumentList @(
            "--inprivate",
            "--remote-debugging-address=127.0.0.1",
            "--remote-debugging-port=9222",
            "--user-data-dir=${profile}",
            "--no-first-run",
            "https://chatgpt.com"
        )
    `;

    powershell(command);

    console.log("[Waiting for Edge CDP...]");

    targets = await waitForCDP();
}

let page = findChatGPTPage(targets);

if (!page) {
    console.log("[Opening ChatGPT tab...]");

    const response = await fetch(
        `${CDP}/json/new?${encodeURIComponent("https://chatgpt.com")}`,
        { method: "PUT" }
    );

    if (!response.ok) {
        throw new Error("Could not open ChatGPT tab through CDP.");
    }

    const started = Date.now();

    while (Date.now() - started < CDP_TIMEOUT) {
        targets = await getTargets();
        page = findChatGPTPage(targets);

        if (page) break;

        await sleep(500);
    }
}

if (!page) {
    throw new Error("ChatGPT tab not found.");
}

console.log("[Connected to ChatGPT through Edge CDP]");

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

    msg.error
        ? p.reject(msg.error)
        : p.resolve(msg.result);
};

function send(method, params = {}) {
    const id = ++nextId;

    return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });

        ws.send(JSON.stringify({ id, method, params }));

        const timer = setTimeout(() => {
            if (pending.has(id)) {
                pending.delete(id);
                reject(new Error(`CDP timeout: ${method}`));
            }
        }, 20000);

        const originalResolve = resolve;
        const originalReject = reject;

        pending.set(id, {
            resolve: value => {
                clearTimeout(timer);
                originalResolve(value);
            },
            reject: error => {
                clearTimeout(timer);
                originalReject(error);
            }
        });
    });
}

async function evaluate(expression) {
    const result = await send("Runtime.evaluate", {
        expression,
        returnByValue: true,
        awaitPromise: true
    });

    if (result.exceptionDetails)
        throw new Error(result.exceptionDetails.text);

    return result.result.value;
}

async function waitForComposer() {
    console.log("[Connecting to ChatGPT...]");

    while (!stopped) {
        const found = await evaluate(
            `!!document.querySelector('textarea[placeholder="Ask ChatGPT"]')`
        );

        if (found) return;

        await sleep(500);
    }
}

async function submitPrompt(prompt) {
    const encoded = JSON.stringify(prompt);

    await evaluate(`(() => {
        const el = document.querySelector(
            'textarea[placeholder="Ask ChatGPT"]'
        );

        if (!el) throw new Error("Composer not found");

        el.focus();

        const setter = Object.getOwnPropertyDescriptor(
            HTMLTextAreaElement.prototype, "value"
        ).set;

        setter.call(el, ${encoded});

        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));

        return true;
    })()`);

    await sleep(300);

    await send("Input.dispatchKeyEvent", {
        type: "keyDown",
        key: "Enter",
        code: "Enter",
        windowsVirtualKeyCode: 13
    });

    await send("Input.dispatchKeyEvent", {
        type: "keyUp",
        key: "Enter",
        code: "Enter",
        windowsVirtualKeyCode: 13
    });
}

async function getState() {
    return evaluate(`(() => {
        const buttons = [
            ...document.querySelectorAll(
                'button[aria-label="Copy response"]'
            )
        ];

        const latest = buttons.at(-1);

        return {
            responseCount: buttons.length,
            text: latest?.closest('li')?.innerText || "",
            generating: [...document.querySelectorAll("button")]
                .some(b => /stop generating/i.test(
                    b.getAttribute("aria-label") || ""
                )),
            composer: !!document.querySelector(
                'textarea[placeholder="Ask ChatGPT"]'
            )
        };
    })()`);
}

async function waitForResponse(previousCount) {
    let lastText = "";
    let stableSince = Date.now();
    let found = false;

    console.log("[Waiting for response...]");

    while (!stopped) {
        await sleep(500);

        const state = await getState();

        if (state.responseCount > previousCount && state.text.trim()) {
            found = true;

            if (state.text !== lastText) {
                lastText = state.text;
                stableSince = Date.now();
            }

            if (
                !state.generating &&
                Date.now() - stableSince >= 3000
            ) {
                return true;
            }
        }

        if (!found && !state.composer)
            throw new Error("Composer disappeared");
    }

    return false;
}

async function clickCopyButton() {
    const rect = await evaluate(`(() => {
        const buttons = [
            ...document.querySelectorAll(
                'button[aria-label="Copy response"]'
            )
        ];

        const button = buttons.at(-1);

        if (!button) return null;

        button.scrollIntoView({
            behavior: "instant",
            block: "center"
        });

        const r = button.getBoundingClientRect();

        return {
            x: r.x + r.width / 2,
            y: r.y + r.height / 2
        };
    })()`);

    if (!rect)
        throw new Error("Copy response button not found");

    await sleep(200);

    await send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: rect.x,
        y: rect.y
    });

    await send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: rect.x,
        y: rect.y,
        button: "left",
        clickCount: 1
    });

    await send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: rect.x,
        y: rect.y,
        button: "left",
        clickCount: 1
    });
}

async function copyLatestResponse() {
    const response = await evaluate(`(async () => {
        const clipboard = navigator.clipboard;

        if (!clipboard)
            throw new Error("Browser clipboard API unavailable");

        const originalWrite = clipboard.write;
        const originalWriteText = clipboard.writeText;

        const captured = {
            plainText: null,
            html: null
        };

        let writeInstalled = false;
        let writeTextInstalled = false;

        try {
            if (typeof originalWrite === "function") {
                clipboard.write = async function(items) {
                    for (const item of items) {
                        const types = [...item.types];

                        if (types.includes("text/plain")) {
                            const blob = await item.getType("text/plain");
                            captured.plainText = await blob.text();
                        }

                        if (types.includes("text/html")) {
                            const blob = await item.getType("text/html");
                            captured.html = await blob.text();
                        }
                    }
                };

                writeInstalled = clipboard.write !== originalWrite;
            }

            if (typeof originalWriteText === "function") {
                clipboard.writeText = async function(text) {
                    captured.plainText = String(text);
                };

                writeTextInstalled =
                    clipboard.writeText !== originalWriteText;
            }

            if (!writeInstalled && !writeTextInstalled)
                throw new Error("Could not intercept browser clipboard API");

            const buttons = [
                ...document.querySelectorAll(
                    'button[aria-label="Copy response"]'
                )
            ];

            const button = buttons.at(-1);

            if (!button)
                throw new Error("Copy response button not found");

            // Invoke the actual button handler without screen coordinates.
            button.click();

            for (let i = 0; i < 100; i++) {
                if (captured.plainText !== null)
                    break;

                await new Promise(resolve => setTimeout(resolve, 50));
            }

            if (captured.plainText === null)
                throw new Error("ChatGPT did not provide text/plain");

            return captured.plainText;

        } finally {
            if (writeInstalled)
                clipboard.write = originalWrite;

            if (writeTextInstalled)
                clipboard.writeText = originalWriteText;
        }
    })()`);

    if (typeof response !== "string" || !response.trim())
        throw new Error("Captured Markdown response is empty");

    return response;
}
try {
    await waitForComposer();

    console.log("\n==================================");
    console.log("       ChatGPT CLI - CDP");
    console.log("==================================");
    console.log("Type your prompt and press Enter.");
    console.log("Ctrl+C to exit.\n");

    while (!stopped) {
        const prompt = await ask("You: ");

        if (stopped || prompt === null)
            break;

        if (!prompt.trim())
            continue;

        try {
            const before = await getState();

            console.log("[Sending...]");

            await submitPrompt(prompt);

            const completed = await waitForResponse(
                before.responseCount
            );

            if (!completed) break;

            console.log("[Clicking Copy button...]");

            const response = await copyLatestResponse();

            console.log("\n========== CHATGPT ==========\n");
            console.log(response);
            console.log("\n=============================\n");

        } catch (error) {
            console.error("\n[Error]", error.message);
            console.log("[You can try another prompt.]\n");
        }
    }

} finally {
    ws.close();
    rl.close();
    console.log("Goodbye!");
}
