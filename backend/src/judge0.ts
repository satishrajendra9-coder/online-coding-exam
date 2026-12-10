
const ids: Record<string, number> = {
  c: Number(process.env.JUDGE0_C_ID || 50),
  cpp: Number(process.env.JUDGE0_CPP_ID || 54),
  java: Number(process.env.JUDGE0_JAVA_ID || 62),
  python: Number(process.env.JUDGE0_PYTHON_ID || 71),
  javascript: Number(process.env.JUDGE0_JS_ID || 63)
};

// Convert text into Base64.
function encodeBase64(value: string): string {
  return Buffer.from(value ?? "", "utf8").toString("base64");
}

// Decode Base64 text safely.
function decodeBase64(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }

  if (value.length === 0) {
    return "";
  }

  return Buffer.from(value, "base64").toString("utf8");
}

// Decode Judge0 response fields.
function decodeResult(data: any) {
  return {
    ...data,
    stdout: decodeBase64(data.stdout),
    stderr: decodeBase64(data.stderr),
    compile_output: decodeBase64(data.compile_output),
    message: decodeBase64(data.message)
  };
}

export async function execute(
  language: string,
  sourceCode: string,
  stdin: string,
  timeLimit: number,
  memoryLimitKb: number
) {
  const base = process.env.JUDGE0_URL;

  if (!base) {
    throw new Error("JUDGE0_URL is not configured.");
  }

  const normalizedLanguage = language.toLowerCase();
  const languageId = ids[normalizedLanguage];

  if (!languageId || !Number.isInteger(languageId)) {
    throw new Error(
      `Unsupported programming language: ${language}`
    );
  }

  const judgeUrl = base.replace(/\/+$/, "");

  const headers: Record<string, string> = {
    "Content-Type": "application/json"
  };

  if (process.env.JUDGE0_AUTH_TOKEN) {
    headers["X-Auth-Token"] = process.env.JUDGE0_AUTH_TOKEN;
  }

  const encodedSource = encodeBase64(sourceCode);
  const encodedInput = encodeBase64(stdin);

  // Debug information: do not log authentication tokens.
  console.log("\n========== JUDGE0 REQUEST ==========");
  console.log("Language:", normalizedLanguage);
  console.log("Language ID:", languageId);
  console.log("Source Code:\n", sourceCode);
  console.log("Input received:", JSON.stringify(stdin));
  console.log("Encoded input:", encodedInput);
  console.log("Time Limit:", timeLimit);
  console.log("Memory Limit (KB):", memoryLimitKb);
  console.log("====================================\n");

  const requestBody = {
    language_id: languageId,
    source_code: encodedSource,
    stdin: encodedInput,
    cpu_time_limit: timeLimit,
    memory_limit: memoryLimitKb
  };

  // Create Judge0 submission.
  const create = await fetch(
    `${judgeUrl}/submissions?base64_encoded=true&wait=true`,
    {
      method: "POST",
      headers,
      body: JSON.stringify(requestBody)
    }
  );

  if (!create.ok) {
    const errorText = await create.text();

    console.error("Judge0 submission request failed:", errorText);

    throw new Error(
      `Judge0 request failed: ${create.status} ${errorText}`
    );
  }

  let result: any = await create.json();

  console.log("\n========== JUDGE0 INITIAL RESPONSE ==========");
  console.log(JSON.stringify(result, null, 2));
  console.log("=============================================\n");

  // Poll if Judge0 has not completed execution.
  if (result.status && Number(result.status.id) <= 2) {
    if (!result.token) {
      throw new Error(
        "Judge0 returned a processing status without a submission token."
      );
    }

    let completed = false;

    for (let i = 0; i < 30; i++) {
      await new Promise(resolve => setTimeout(resolve, 1000));

      const poll = await fetch(
        `${judgeUrl}/submissions/${encodeURIComponent(result.token)}?base64_encoded=true`,
        { headers }
      );

      if (!poll.ok) {
        const errorText = await poll.text();

        console.error("Judge0 polling failed:", errorText);

        throw new Error(
          `Judge0 polling failed: ${poll.status} ${errorText}`
        );
      }

      result = await poll.json();

      console.log(
        `Judge0 polling attempt ${i + 1}:`,
        result.status?.description
      );

      if (
        result.status &&
        Number(result.status.id) > 2
      ) {
        completed = true;
        break;
      }
    }

    if (!completed) {
      throw new Error(
        "Judge0 execution timed out while waiting for the result."
      );
    }
  }

  const finalResult = decodeResult(result);

  console.log("\n========== JUDGE0 FINAL RESULT ==========");
  console.log("Status:", finalResult.status);
  console.log("Stdout:", finalResult.stdout);
  console.log("Stderr:", finalResult.stderr);
  console.log("Compile Output:", finalResult.compile_output);
  console.log("Message:", finalResult.message);
  console.log("=========================================\n");

  return finalResult;
}
