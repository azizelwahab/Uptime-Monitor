const {
  assertPolicy,
  createOmniRoute,
  localKey,
  model,
  origin,
} = require('./omniroute');
const { writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const marker = 'UPTIME_OMNI_OK';
const instruction =
  'Call read_fixture once with name fixture.js. Then respond with the marker from its result.';
const name = 'read_fixture';
const fields = {
  type: 'object',
  properties: { name: { type: 'string' } },
  required: ['name'],
};
async function payload(r) {
  const text = await r.text();
  const sse = (r.headers.get('content-type') ?? '').includes(
    'text/event-stream',
  );
  const events = sse
    ? text
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .flatMap((l) => {
          try {
            return [JSON.parse(l.slice(5))];
          } catch {
            return [];
          }
        })
    : [];
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    // Streaming responses are parsed as individual events above.
  }
  console.log(
    'HTTP',
    r.status,
    'SSE',
    sse,
    'events',
    events.length,
    'error',
    json?.error?.code ?? json?.error?.type ?? 'none',
  );
  return { events, json, sse };
}
(async () => {
  assertPolicy();
  const startedAt = new Date().toISOString();
  const key = localKey(),
    gateway = createOmniRoute({ key, guard: assertPolicy });
  for (const auth of [null, 'synthetic-invalid-key', key]) {
    const r = await fetch(origin + '/v1/models?prefix=canonical', {
      headers: auth ? { Authorization: 'Bearer ' + auth } : {},
      signal: AbortSignal.timeout(10000),
    });
    const data = r.ok ? (await r.json()).data : undefined;
    await r.body?.cancel().catch(() => {});
    if (
      auth === key
        ? !r.ok || !data?.some((x) => x.id === model)
        : r.status !== 401 && r.status !== 403
    )
      throw new Error(
        'OmniRoute catalog authentication or model verification failed',
      );
    console.log(
      'catalog',
      auth === key ? 'local key' : auth ? 'invalid key' : 'anonymous',
      r.status,
      'configured route',
      data?.some((x) => x.id === model),
      'visible count',
      data?.length,
    );
  }
  const tests = {
    responses: async () => {
      const input = [{ role: 'user', content: instruction }];
      const tools = [
        {
          type: 'function',
          name,
          description: 'Read a synthetic marker',
          parameters: fields,
        },
      ];
      const first = await payload(
        await gateway.send('/v1/responses', {
          input,
          tools,
          tool_choice: 'required',
          stream: true,
          store: false,
        }),
      );
      const item = first.events
        .map((e) => e.item)
        .findLast(
          (x) =>
            x?.type === 'function_call' &&
            x.name === name &&
            x.call_id &&
            x.arguments,
        );
      if (!item) return false;
      const second = await payload(
        await gateway.send('/v1/responses', {
          input: [
            ...input,
            {
              type: 'function_call',
              name,
              call_id: item.call_id,
              arguments: item.arguments,
            },
            {
              type: 'function_call_output',
              call_id: item.call_id,
              output: marker,
            },
          ],
          tools,
          tool_choice: 'none',
          stream: true,
          store: false,
        }),
      );
      return (
        second.sse &&
        second.events
          .filter((e) => e.type === 'response.output_text.delta')
          .map((e) => e.delta)
          .join('')
          .includes(marker) &&
        second.events.some((e) => e.type === 'response.completed')
      );
    },
    messages: async () => {
      const messages = [{ role: 'user', content: instruction }],
        tools = [
          {
            name,
            description: 'Read a synthetic marker',
            input_schema: fields,
          },
        ];
      const first = await payload(
        await gateway.send('/v1/messages', {
          messages,
          tools,
          tool_choice: { type: 'tool', name },
          max_tokens: 350,
        }),
      );
      const tool = first.json?.content?.find(
        (x) => x.type === 'tool_use' && x.name === name,
      );
      if (!tool) return false;
      const second = await payload(
        await gateway.send('/v1/messages', {
          messages: [
            ...messages,
            { role: 'assistant', content: first.json.content },
            {
              role: 'user',
              content: [
                { type: 'tool_result', tool_use_id: tool.id, content: marker },
              ],
            },
          ],
          tools,
          max_tokens: 350,
          stream: true,
        }),
      );
      return (
        second.sse &&
        second.events
          .filter((e) => e.type === 'content_block_delta')
          .map((e) => e.delta?.text ?? '')
          .join('')
          .includes(marker) &&
        second.events.some((e) => e.type === 'message_stop')
      );
    },
    gemini: async () => {
      const tools = [
        {
          functionDeclarations: [
            {
              name,
              description: 'Read a synthetic marker',
              parameters: fields,
            },
          ],
        },
      ];
      const contents = [{ role: 'user', parts: [{ text: instruction }] }];
      const first = await payload(
        await gateway.sendGemini('generateContent', {
          contents,
          tools,
          toolConfig: {
            functionCallingConfig: {
              mode: 'ANY',
              allowedFunctionNames: [name],
            },
          },
        }),
      );
      const candidate = first.json?.candidates?.[0]?.content;
      if (!candidate?.parts?.some((p) => p.functionCall?.name === name))
        return false;
      const second = await payload(
        await gateway.sendGemini('streamGenerateContent', {
          contents: [
            ...contents,
            candidate,
            {
              role: 'user',
              parts: [{ functionResponse: { name, response: { marker } } }],
            },
          ],
          tools,
          toolConfig: { functionCallingConfig: { mode: 'NONE' } },
        }),
      );
      return (
        second.sse &&
        second.events
          .flatMap((e) => e.candidates?.[0]?.content?.parts ?? [])
          .map((part) => part.text ?? '')
          .join('')
          .includes(marker)
      );
    },
  };
  const protocols = [];
  for (const protocol of Object.keys(tests)) {
    try {
      const passed = await tests[protocol]();
      console.log(protocol, 'round trip', passed);
      if (passed) protocols.push(protocol);
    } catch (error) {
      console.log(protocol, 'failed', error.name);
    }
  }
  const ledger = new DatabaseSync(
    join(process.env.APPDATA, 'OmniRoute', 'storage.sqlite'),
    { readOnly: true },
  );
  try {
    const entries = ledger
      .prepare(
        'SELECT model, provider_cost_usd, calculated_cost_usd FROM usage_history WHERE api_key_name=? AND timestamp>=? AND success=1',
      )
      .all('AI-Agents-Free', startedAt);
    console.log('Successful OmniRoute usage', JSON.stringify(entries));
    if (
      entries.some(
        (entry) => entry.provider_cost_usd > 0 || entry.calculated_cost_usd > 0,
      )
    ) {
      protocols.length = 0;
      console.error(
        'OmniRoute reported a charge. The alternative stays disabled.',
      );
    }
  } finally {
    ledger.close();
  }
  writeFileSync(
    join(
      process.env.LOCALAPPDATA,
      'UptimeMonitorAgentTools',
      'omniroute-verified.json',
    ),
    JSON.stringify({
      origin,
      model,
      protocols,
      verifiedAt: new Date().toISOString(),
    }),
  );
  if (!protocols.length) process.exitCode = 1;
})().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
