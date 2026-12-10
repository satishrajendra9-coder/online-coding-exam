const ids = {
    c: Number(process.env.JUDGE0_C_ID || 50),
    cpp: Number(process.env.JUDGE0_CPP_ID || 54),
    java: Number(process.env.JUDGE0_JAVA_ID || 62),
    python: Number(process.env.JUDGE0_PYTHON_ID || 71),
    javascript: Number(process.env.JUDGE0_JS_ID || 63)
};
// Convert text to Base64 before sending it to Judge0.
function encodeBase64(value) {
    return Buffer.from(value ?? "", "utf8").toString("base64");
}
// Decode Base64 output received from Judge0.
function decodeBase64(value) {
    if (typeof value !== "string" || value.length === 0) {
        return value === "" ? "" : null;
    }
    return Buffer.from(value, "base64").toString("utf8");
}
// Decode output fields while preserving the other Judge0 response fields.
function decodeResult(data) {
    return {
        ...data,
        stdout: decodeBase64(data.stdout),
        stderr: decodeBase64(data.stderr),
        compile_output: decodeBase64(data.compile_output),
        message: decodeBase64(data.message)
    };
}
export async function execute(language, sourceCode, stdin, timeLimit, memoryLimitKb) {
    const base = process.env.JUDGE0_URL;
    if (!base) {
        throw new Error("JUDGE0_URL is not configured");
    }
    const languageId = ids[language.toLowerCase()];
    if (!languageId) {
        throw new Error(`Unsupported programming language: ${language}`);
    }
    const judgeUrl = base.replace(/\/$/, "");
    const headers = {
        "Content-Type": "application/json"
    };
    if (process.env.JUDGE0_AUTH_TOKEN) {
        headers["X-Auth-Token"] = process.env.JUDGE0_AUTH_TOKEN;
    }
    // Send Base64-encoded source code and input.
    const create = await fetch(`${judgeUrl}/submissions?base64_encoded=true&wait=true`, {
        method: "POST",
        headers,
        body: JSON.stringify({
            language_id: languageId,
            source_code: encodeBase64(sourceCode),
            stdin: encodeBase64(stdin),
            cpu_time_limit: timeLimit,
            memory_limit: memoryLimitKb
        })
    });
    if (!create.ok) {
        throw new Error(`Judge0 request failed: ${create.status} ${await create.text()}`);
    }
    let result = await create.json();
    // If execution is still processing, poll Judge0 for the result.
    if (result.token && result.status?.id <= 2) {
        for (let i = 0; i < 30; i++) {
            await new Promise(resolve => setTimeout(resolve, 1000));
            const poll = await fetch(`${judgeUrl}/submissions/${result.token}?base64_encoded=true`, { headers });
            if (!poll.ok) {
                throw new Error(`Judge0 polling failed: ${poll.status} ${await poll.text()}`);
            }
            const data = await poll.json();
            if (data.status?.id > 2) {
                return decodeResult(data);
            }
        }
        throw new Error("Judge0 execution timed out while waiting for result");
    }
    return decodeResult(result);
}
