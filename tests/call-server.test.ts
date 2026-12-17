import assert from 'node:assert/strict';
import test from 'node:test';
import { startCallServer } from '../runtime/call-server.mjs';

const outputItem = (text: string) => ({ type: 'message', content: [{ type: 'output_text', text }] });

test('HTTPS text fallback uses the resolved model and handles the output cap', async (t) => {
  const oldTextModel = process.env.NINJA_TEXT_MODEL;
  const oldCallModel = process.env.NINJA_CALL_MODEL;
  t.after(() => {
    if (oldTextModel === undefined) delete process.env.NINJA_TEXT_MODEL;
    else process.env.NINJA_TEXT_MODEL = oldTextModel;
    if (oldCallModel === undefined) delete process.env.NINJA_CALL_MODEL;
    else process.env.NINJA_CALL_MODEL = oldCallModel;
  });
  delete process.env.NINJA_CALL_MODEL;

  const cases = [
    { name: 'default unchanged', model: 'gpt-4.1-mini' },
    { name: 'environment opt-in', env: 'gpt-6-luna', model: 'gpt-6-luna' },
    { name: 'ordinary option wins', env: 'gpt-6-luna', option: 'gpt-4.1', model: 'gpt-4.1' },
    { name: 'Luna option wins', env: 'gpt-4.1', option: 'gpt-6-luna', model: 'gpt-6-luna' },
  ];
  for (const { name, env, option, model } of cases) {
    await t.test(name, async (caseTest) => {
      if (env === undefined) delete process.env.NINJA_TEXT_MODEL;
      else process.env.NINJA_TEXT_MODEL = env;
      const calls: { url: string; body: Record<string, unknown> }[] = [];
      const capped = { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } };
      let next: { status: string; incomplete_details?: { reason: string }; output: unknown[] } =
        { status: 'completed', output: [outputItem('Visible reply')] };
      const service = await startCallServer({
        apiKey: 'unused-test-key', textModel: option,
        fetch: async (url: string, init: RequestInit) => {
          calls.push({ url, body: JSON.parse(String(init.body)) });
          return Response.json(next);
        },
      });
      caseTest.after(service.close);
      const headers = {
        origin: service.origin,
        'x-ninja-token': new URL(service.url).hash.slice(1),
        'content-type': 'application/json',
      };
      const post = (route: string, data: object) => fetch(service.origin + route, {
        method: 'POST', headers, body: JSON.stringify(data),
      });

      const status = await post('/api/status', {});
      assert.equal(status.status, 200);
      const config = await status.json();
      assert.equal(config.text_model, model);
      assert.equal(config.model, 'gpt-realtime-2.1');
      assert.equal(config.active, false);
      assert.equal(calls.length, 0);

      const reply = await post('/api/text', { text: 'Sample' });
      assert.equal(reply.status, 200);
      assert.deepEqual(await reply.json(), { text: 'Visible reply' });
      assert.equal(calls.length, 1);
      const request = calls[0];
      assert.equal(request.url, 'https://api.openai.com/v1/responses');
      assert.equal(request.body.model, model);
      assert.equal(request.body.max_output_tokens, 800);
      assert.equal(request.body.store, false);
      assert.equal(request.body.input, 'Sample');
      if (model === 'gpt-6-luna') assert.deepEqual(request.body.reasoning, { effort: 'none' });
      else assert.equal(Object.hasOwn(request.body, 'reasoning'), false);

      next = { ...capped, output: [{ type: 'reasoning' }] };
      const empty = await post('/api/text', { text: 'Another sample' });
      assert.equal(empty.status, 400);
      assert.match((await empty.json()).error, /800-token output limit.*shorter/);

      next = { ...capped, output: [outputItem('Usable partial reply')] };
      const partial = await post('/api/text', { text: 'Final sample' });
      assert.equal(partial.status, 200);
      assert.deepEqual(await partial.json(), { text: 'Usable partial reply' });
      assert.deepEqual(calls.map(call => call.url), Array(3).fill('https://api.openai.com/v1/responses'));
    });
  }
});
