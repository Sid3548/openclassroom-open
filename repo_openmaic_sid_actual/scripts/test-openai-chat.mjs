#!/usr/bin/env node

const apiKey = process.env.OPENAI_API_KEY;

if (!apiKey) {
  console.error('Missing OPENAI_API_KEY');
  process.exit(1);
}

const model = process.argv[2] || 'gpt-5-mini';
const baseUrl = process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1';

const requestBody = {
  model,
  messages: [
    {
      role: 'user',
      content: 'Reply with exactly: WORKING',
    },
  ],
  max_completion_tokens: 64,
};

async function postJson(path, body) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  const text = await response.text();

  return {
    ok: response.ok,
    status: response.status,
    text,
  };
}

async function testNonStream() {
  const result = await postJson('/chat/completions', requestBody);
  console.log('NON_STREAM_STATUS', result.status);

  if (!result.ok) {
    console.log(result.text);
    return false;
  }

  const data = JSON.parse(result.text);
  const content = data?.choices?.[0]?.message?.content ?? '';
  console.log('NON_STREAM_CONTENT', JSON.stringify(content));
  return true;
}

async function testStream() {
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      ...requestBody,
      stream: true,
    }),
  });

  console.log('STREAM_STATUS', response.status);

  if (!response.ok || !response.body) {
    console.log(await response.text());
    return false;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let aggregated = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split('\n\n');
    buffer = parts.pop() || '';

    for (const part of parts) {
      const lines = part
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.startsWith('data:'));

      for (const line of lines) {
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;

        try {
          const json = JSON.parse(payload);
          const delta = json?.choices?.[0]?.delta?.content;
          if (typeof delta === 'string') aggregated += delta;
        } catch {
          // Ignore malformed partial event payloads
        }
      }
    }
  }

  console.log('STREAM_CONTENT', JSON.stringify(aggregated));
  return true;
}

async function main() {
  console.log('MODEL', model);
  const nonStreamOk = await testNonStream();
  const streamOk = await testStream();
  process.exit(nonStreamOk && streamOk ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
