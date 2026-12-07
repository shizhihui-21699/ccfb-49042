#!/usr/bin/env node
/**
 * 命令行入口：
 *   node src/cli.ts <input.json> [--format json|text] [--out <file>]
 * 读取 SessionInput JSON，输出 SessionReport（默认 JSON 到 stdout）。
 */
import { readFile, writeFile } from 'node:fs/promises';
import { formatReportText } from './report.ts';
import { evaluateSession } from './service.ts';

function usage(): string {
  return [
    '用法: node src/cli.ts <session.json> [--format json|text] [--out <输出文件>]',
    '',
    '  session.json  符合 SessionInput 的 JSON（两耳气导/骨导初测值 + 换能器）',
    '  --format      json（默认，机器可读）| text（中文可读报告）',
    '  --out         把报告写入文件而非 stdout',
    '',
    '示例: npm run demo',
  ].join('\n');
}

function getFlag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    process.stdout.write(usage() + '\n');
    return;
  }
  const inputPath = args[0];
  const format = getFlag(args, '--format') ?? 'json';
  const outPath = getFlag(args, '--out');

  let raw: string;
  try {
    raw = await readFile(inputPath, 'utf8');
  } catch (err) {
    process.stderr.write(`无法读取输入文件 ${inputPath}: ${(err as Error).message}\n`);
    process.exitCode = 2;
    return;
  }

  let input: unknown;
  try {
    input = JSON.parse(raw);
  } catch (err) {
    process.stderr.write(`输入 JSON 解析失败: ${(err as Error).message}\n`);
    process.exitCode = 2;
    return;
  }

  let report;
  try {
    report = evaluateSession(input as Parameters<typeof evaluateSession>[0]);
  } catch (err) {
    process.stderr.write(`判定失败: ${(err as Error).message}\n`);
    process.exitCode = 1;
    return;
  }

  const output = format === 'text' ? formatReportText(report) : JSON.stringify(report, null, 2);
  if (outPath) {
    await writeFile(outPath, output + (format === 'text' ? '\n' : ''), 'utf8');
    process.stderr.write(`报告已写入 ${outPath}\n`);
  } else {
    process.stdout.write(output + '\n');
  }
}

main().catch((err) => {
  process.stderr.write(`致命错误: ${(err as Error).stack ?? String(err)}\n`);
  process.exit(1);
});
