import http from 'node:http';
import fs from 'node:fs';
import { join } from 'node:path';

const OUT = process.env.MOCK_OUT;
const PORT = Number(process.env.MOCK_PORT ?? 18801);
let n = 0;

const sysText = (j) => (Array.isArray(j.system) ? j.system.map((b) => b.text).join('\n') : j.system ?? '');

function decide(j) {
  const sys = sysText(j);
  if (!j.tools?.length) return [{ type: 'text', text: 'Superagent Boot' }];

  const toolNames = Object.fromEntries(
    j.messages
      .flatMap((m) => (Array.isArray(m.content) ? m.content : []))
      .filter((b) => b.type === 'tool_use')
      .map((b) => [b.id, b.name]),
  );
  const called = Object.values(toolNames);
  const userMsgsText = JSON.stringify((j.messages || []).filter((m) => m.role === 'user'));

  if (sys.includes('Superagent Worker Assignment')) {
    if (!called.includes('write')) {
      return [{
        type: 'tool_use', id: `tu_${n}_write`, name: 'write',
        input: { file_path: 'boot-report.md', content: 'Native worker report' },
      }];
    }
    if (!called.includes('superagent_report')) {
      return [{
        type: 'tool_use',
        id: `tu_${n}_rep`,
        name: 'superagent_report',
        input: {
          status: 'ready',
          summary: 'Boot worker completed and verified task cleanly.',
          artifacts: [{ label: 'Boot Report', path: 'boot-report.md', kind: 'file' }],
        },
      }];
    }
    return [{ type: 'text', text: 'Worker assignment completed and reported.' }];
  }

  if (sys.includes('Superagent Coordinator Mode')) {
    if (userMsgsText.includes('[Superagent Report] Task')) {
      return [{ type: 'text', text: '已收到 Worker 汇报并整理完成。' }];
    }
    if (!called.includes('superagent_memory_update')) {
      return [{
        type: 'tool_use',
        id: `tu_${n}_mem`,
        name: 'superagent_memory_update',
        input: {
          mode: 'append',
          section: 'Boot Preferences',
          content: 'Verify presets and usage ledger during real DSH boot.',
        },
      }];
    }
    if (!called.includes('superagent_dispatch')) {
      return [{
        type: 'tool_use',
        id: `tu_${n}_disp`,
        name: 'superagent_dispatch',
        input: {
          title: 'Boot Smoke Worker Task',
          brief: 'Complete a synthetic smoke task and report ready.',
          role: 'worker',
        },
      }];
    }
    return [{ type: 'text', text: '已记录记忆并派发独立 Worker 执行。' }];
  }

  return [{ type: 'text', text: 'OK' }];
}

http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    n += 1;
    fs.writeFileSync(join(OUT, `req-${String(n).padStart(3, '0')}.json`), body);
    const j = JSON.parse(body);

    if (!j.stream) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        id: `msg_${n}`,
        type: 'message',
        role: 'assistant',
        model: j.model,
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'Superagent Boot' }],
        usage: { input_tokens: 15, output_tokens: 5 },
      }));
      return;
    }

    const content = decide(j);
    const stop = content[0].type === 'tool_use' ? 'tool_use' : 'end_turn';
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const ev = (t, d) => res.write(`event: ${t}\ndata: ${JSON.stringify({ type: t, ...d })}\n\n`);
    ev('message_start', {
      message: {
        id: `msg_${n}`,
        type: 'message',
        role: 'assistant',
        model: j.model,
        content: [],
        stop_reason: null,
        usage: { input_tokens: 120, output_tokens: 1 },
      },
    });
    content.forEach((b, i) => {
      if (b.type === 'text') {
        ev('content_block_start', { index: i, content_block: { type: 'text', text: '' } });
        ev('content_block_delta', { index: i, delta: { type: 'text_delta', text: b.text } });
      } else {
        ev('content_block_start', { index: i, content_block: { type: 'tool_use', id: b.id, name: b.name, input: {} } });
        ev('content_block_delta', { index: i, delta: { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } });
      }
      ev('content_block_stop', { index: i });
    });
    ev('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { input_tokens: 120, output_tokens: 45 } });
    ev('message_stop', {});
    res.end();
  });
}).listen(PORT, '127.0.0.1', () => console.log('sa-mock up'));
