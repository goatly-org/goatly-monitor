// Runs a shell command and measures it: wall time, the peak memory of its process tree, and
// the steps that Gatsby and goatly report ("success run page queries - 12.345s").
import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import type { Machine, Stat } from "./types.ts"

export interface Run {
  exit: number | null
  seconds: number
  /** peak proportional set size (PSS) of all processes of the command; null without /proc */
  peakMemoryMB: number | null
  steps: { name: string; seconds: number }[]
}

export interface Running {
  /** resolves when the command and everything it started has ended */
  done: Promise<Run>
  /** the output so far, without colors */
  output: () => string
  stop: () => Promise<Run>
}

// reading smaps_rollup costs kernel time in proportion to the memory, so not more often
const SAMPLE_MS = 1000
/** the running commands, so that none outlives the monitor */
const running = new Set<number>()
process.on("exit", () => running.forEach(killTree))
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => process.exit(1))
const hasProc = fs.existsSync("/proc/self/smaps_rollup")

/** The command's process tree: its session, plus children that started a session of their own. */
function processes(root: number): number[] {
  const parents = new Map<number, number>()
  const tree = new Set([root])
  for (const entry of fs.readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue
    try {
      // "pid (comm) state ppid pgrp session …": comm can contain spaces and parentheses
      const stat = fs.readFileSync(`/proc/${entry}/stat`, "utf8")
      const [, ppid, , session] = stat.slice(stat.lastIndexOf(")") + 2).split(" ")
      parents.set(Number(entry), Number(ppid))
      if (Number(session) === root) tree.add(Number(entry))
    } catch {
      // the process ended while we read
    }
  }
  for (let size = 0; size !== tree.size;) {
    size = tree.size
    for (const [pid, ppid] of parents) if (tree.has(ppid)) tree.add(pid)
  }
  return [...tree]
}

/** Ends a command and all that it started, also what moved to a process group of its own. */
function killTree(root: number): void {
  const pids = hasProc ? processes(root).map((pid) => (pid === root ? -root : pid)) : [-root]
  for (const pid of pids) {
    try {
      process.kill(pid, "SIGKILL")
    } catch {
      // already gone
    }
  }
}

function pssKB(pid: number): number {
  try {
    const rollup = fs.readFileSync(`/proc/${pid}/smaps_rollup`, "utf8")
    return Number(/^Pss:\s+(\d+)/m.exec(rollup)?.[1] ?? 0)
  } catch {
    return 0
  }
}

export function parseSteps(output: string): Run["steps"] {
  const steps = new Map<string, number>()
  for (const [, name, seconds] of output.matchAll(/^success (.+?) - (\d+(?:\.\d+)?)s\b/gm)) {
    steps.set(name!, (steps.get(name!) ?? 0) + Number(seconds))
  }
  return [...steps]
    .map(([name, seconds]) => ({ name, seconds: Number(seconds.toFixed(3)) }))
    .sort((a, b) => b.seconds - a.seconds)
}

/** Starts `command` with `sh -c` in a session of its own, and appends its output to `log`. */
export function start(
  command: string,
  options: { cwd: string; env: NodeJS.ProcessEnv; log: string; timeoutSeconds?: number },
): Running {
  fs.mkdirSync(path.dirname(options.log), { recursive: true })
  const log = fs.createWriteStream(options.log, { flags: "a" })
  log.write(`\n$ ${command}\n`)
  const started = performance.now()
  const child = spawn("sh", ["-c", command], {
    cwd: options.cwd,
    env: options.env,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  })
  running.add(child.pid!)
  let output = ""
  for (const stream of [child.stdout, child.stderr]) {
    stream.on("data", (chunk: Buffer) => {
      log.write(chunk)
      // oxlint-disable-next-line no-control-regex
      output += chunk.toString().replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")
    })
  }

  let peakKB = 0
  const sample = () => {
    let total = 0
    for (const pid of processes(child.pid!)) total += pssKB(pid)
    peakKB = Math.max(peakKB, total)
  }
  const sampler = hasProc ? setInterval(sample, SAMPLE_MS) : undefined
  const kill = () => killTree(child.pid!)
  const timeout = setTimeout(kill, (options.timeoutSeconds ?? 3600) * 1000)

  const done = new Promise<Run>((resolve) => {
    child.on("close", (exit) => {
      const seconds = (performance.now() - started) / 1000
      clearInterval(sampler)
      clearTimeout(timeout)
      kill() // what the command left running
      running.delete(child.pid!)
      log.end()
      resolve({
        exit,
        seconds: Number(seconds.toFixed(2)),
        peakMemoryMB: hasProc ? Math.round(peakKB / 1024) : null,
        steps: parseSteps(output),
      })
    })
  })
  return {
    done,
    output: () => output,
    stop: () => {
      try {
        process.kill(-child.pid!, "SIGTERM")
      } catch {
        // already gone
      }
      setTimeout(kill, 5000).unref()
      return done
    },
  }
}

export const run = (command: string, options: Parameters<typeof start>[1]) =>
  start(command, options).done

export function stat(values: number[]): Stat {
  const sorted = values.toSorted((a, b) => a - b)
  const middle = sorted.length >> 1
  const median = sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2
  return {
    median: Number(median.toFixed(2)),
    min: sorted[0]!,
    max: sorted.at(-1)!,
    runs: values,
  }
}

export function machine(node: string): Machine {
  let osName = `${os.type()} ${os.release()}`
  try {
    osName = /^PRETTY_NAME="(.+)"$/m.exec(fs.readFileSync("/etc/os-release", "utf8"))?.[1] ?? osName
  } catch {
    // not Linux
  }
  return {
    cpu: os.cpus()[0]?.model.trim() ?? "unknown",
    cores: os.availableParallelism(),
    memoryGB: Math.round(os.totalmem() / 2 ** 30),
    os: osName,
    node,
  }
}
