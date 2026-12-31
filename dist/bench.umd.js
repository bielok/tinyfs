(function(root, factory) {
  if (typeof define === "function" && define.amd)
    define([], factory);
  else if (typeof exports === "object")
    module.exports = factory();
  else
    root.bench = factory();
})(typeof self !== "undefined" ? self : this, function() {
// bench/bench.ts
function computeStats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  const sum = values.reduce((a, b) => a + b, 0);
  const idx = (pct) => Math.min(Math.floor(n * pct), n - 1);
  return {
    mean: sum / n,
    min: sorted[0],
    p50: sorted[idx(0.5)],
    p95: sorted[idx(0.95)],
    p99: sorted[idx(0.99)],
    max: sorted[n - 1]
  };
}
function joinRow(...cols) {
  return cols.join(" ");
}
function pad(s, w) {
  return s.length >= w ? s : s + " ".repeat(w - s.length);
}
function lpad(v, w) {
  return v.toFixed(1).padStart(w);
}
function fmtOps(v) {
  return Math.round(v).toString().padStart(10);
}
function fmtMBs(bytes, mean_us) {
  const mbs = bytes / mean_us;
  return mbs.toFixed(2).padStart(8);
}
function fmtSize(bytes) {
  if (bytes < 1000)
    return bytes + "B";
  if (bytes < 1e6)
    return (bytes / 1000).toFixed(0) + "KB";
  return (bytes / 1e6).toFixed(2) + "MB";
}
async function runLatencyBenchmarks(fs) {
  const sb = {
    size: 0,
    mode: 0,
    nlink: 0
  };
  const fd_setup = await fs.open("/__bench_file", 64 /* CREATE */ | 2 /* READ_WRITE */);
  const file_data = new Uint8Array(1000).fill(65);
  await fs.write(fd_setup, file_data, 1000);
  fs.close(fd_setup);
  const ITERATIONS = 500;
  const WARMUP = 100;
  const results = [];
  async function run(name, fn) {
    for (let i = 0;i < WARMUP; i++)
      await fn();
    const lats = [];
    for (let i = 0;i < ITERATIONS; i++) {
      const t0 = performance.now();
      await fn();
      lats.push((performance.now() - t0) * 1000);
    }
    results.push({
      name,
      warmup: WARMUP,
      iterations: ITERATIONS,
      latencies_us: lats
    });
  }
  await run('stat("/")', async () => {
    await fs.stat("/", sb);
  });
  await run("stat(file)", async () => {
    await fs.stat("/__bench_file", sb);
  });
  await run("open+close", async () => {
    const f = await fs.open("/__bench_file", 0 /* READ */);
    fs.close(f);
  });
  await run("write 100B", async () => {
    const f = await fs.open("/__bench_file", 2 /* READ_WRITE */);
    const buf = new Uint8Array(100).fill(66);
    await fs.write(f, buf, 100);
    fs.close(f);
  });
  await run("read 100B", async () => {
    const f = await fs.open("/__bench_file", 0 /* READ */);
    const buf = new Uint8Array(100);
    await fs.lseek(f, 0, 0 /* SET */);
    await fs.read(f, buf, 100);
    fs.close(f);
  });
  await run("mkdir+rmdir", async () => {
    await fs.mkdir("/__bench_mkdir");
    await fs.stat("/__bench_mkdir", sb);
    await fs.rmdir("/__bench_mkdir");
  });
  await run("create+unlink", async () => {
    const f = await fs.open("/__bench_create", 64 /* CREATE */ | 2 /* READ_WRITE */);
    await fs.write(f, new Uint8Array(10).fill(67), 10);
    fs.close(f);
    await fs.unlink("/__bench_create");
  });
  await run('readdir("/")', async () => {
    await fs.readdir("/");
  });
  await run("link+unlink", async () => {
    await fs.link("/__bench_file", "/__bench_link");
    const sb_link = { size: 0, mode: 0, nlink: 0 };
    await fs.stat("/__bench_link", sb_link);
    await fs.unlink("/__bench_link");
  });
  await run("seek", async () => {
    const f = await fs.open("/__bench_file", 0 /* READ */);
    await fs.lseek(f, 0, 0 /* SET */);
    await fs.lseek(f, 10, 1 /* CURRENT */);
    await fs.lseek(f, 0, 2 /* END */);
    fs.close(f);
  });
  await run("rename", async () => {
    const f = await fs.open("/__bench_rename_a", 64 /* CREATE */ | 2 /* READ_WRITE */);
    fs.close(f);
    await fs.rename("/__bench_rename_a", "/__bench_rename_b");
    await fs.stat("/__bench_rename_b", sb);
    await fs.unlink("/__bench_rename_b");
  });
  return results;
}
var DEFAULT_SIZE_CONFIGS = [
  { size: 100, warmup: 100, iter: 1000 },
  { size: 1000, warmup: 100, iter: 1000 },
  { size: 1e4, warmup: 50, iter: 500 },
  { size: 1e5, warmup: 25, iter: 200 },
  { size: 1e6, warmup: 10, iter: 50 },
  { size: 1e7, warmup: 5, iter: 10 }
];
async function runThroughputBenchmarks(fs, configs = DEFAULT_SIZE_CONFIGS) {
  const results = [];
  for (const cfg of configs) {
    const size = cfg.size;
    const WARMUP = cfg.warmup;
    const ITER = cfg.iter;
    for (let i = 0;i < WARMUP; i++) {
      const fd = await fs.open("/__bench_tp", 64 /* CREATE */ | 2 /* READ_WRITE */);
      await fs.write(fd, new Uint8Array(size).fill(65), size);
      fs.close(fd);
      await fs.unlink("/__bench_tp");
    }
    const write_latencies = [];
    for (let i = 0;i < ITER; i++) {
      const t0 = performance.now();
      const fd = await fs.open("/__bench_tp", 64 /* CREATE */ | 2 /* READ_WRITE */);
      await fs.write(fd, new Uint8Array(size).fill(65), size);
      fs.close(fd);
      await fs.unlink("/__bench_tp");
      write_latencies.push((performance.now() - t0) * 1000);
    }
    results.push({
      size_bytes: size,
      op: "write",
      iterations: ITER,
      warmup: WARMUP,
      latencies_us: write_latencies
    });
    const fd_create = await fs.open("/__bench_tp_read", 64 /* CREATE */ | 2 /* READ_WRITE */);
    await fs.write(fd_create, new Uint8Array(size).fill(66), size);
    fs.close(fd_create);
    for (let i = 0;i < WARMUP; i++) {
      const fdr = await fs.open("/__bench_tp_read", 0 /* READ */);
      await fs.read(fdr, new Uint8Array(size), size);
      fs.close(fdr);
    }
    const read_latencies = [];
    for (let i = 0;i < ITER; i++) {
      const t0 = performance.now();
      const fdr = await fs.open("/__bench_tp_read", 0 /* READ */);
      await fs.read(fdr, new Uint8Array(size), size);
      fs.close(fdr);
      read_latencies.push((performance.now() - t0) * 1000);
    }
    results.push({
      size_bytes: size,
      op: "read",
      iterations: ITER,
      warmup: WARMUP,
      latencies_us: read_latencies
    });
    await fs.unlink("/__bench_tp_read");
  }
  return results;
}
function printLatencyTable(results) {
  const lines = ["", "Single-operation latency:"];
  const hdr = joinRow(pad("op", 18), "mean/us".padStart(9), "min/us".padStart(9), "p50/us".padStart(9), "p95/us".padStart(9), "p99/us".padStart(9), "max/us".padStart(9), "ops/sec".padStart(10));
  lines.push(hdr);
  lines.push("-".repeat(hdr.length));
  for (const r of results) {
    const s = computeStats(r.latencies_us);
    lines.push(joinRow(pad(r.name.slice(0, 17), 18), lpad(s.mean, 9), lpad(s.min, 9), lpad(s.p50, 9), lpad(s.p95, 9), lpad(s.p99, 9), lpad(s.max, 9), fmtOps(1e6 / s.mean)));
  }
  return lines.join(`
`);
}
function printThroughputTable(results) {
  const lines = ["", "Throughput by file size:"];
  const hdr = joinRow(pad("size", 8), pad("op", 7), "n".padStart(6), "mean/us".padStart(9), "p95/us".padStart(9), "MB/s".padStart(8), "ops/sec".padStart(10));
  lines.push(hdr);
  lines.push("-".repeat(hdr.length));
  for (const r of results) {
    const s = computeStats(r.latencies_us);
    lines.push(joinRow(pad(fmtSize(r.size_bytes), 8), pad(r.op, 7), String(r.iterations).padStart(6), lpad(s.mean, 9), lpad(s.p95, 9), fmtMBs(r.size_bytes, s.mean), fmtOps(1e6 / s.mean)));
  }
  return lines.join(`
`);
}
function printSummary(latency, throughput) {
  const total_ops = latency.reduce((s, r) => s + r.iterations, 0);
  const min_mean = Math.min(...latency.map((r) => computeStats(r.latencies_us).mean));
  const total_tp_ops = throughput.reduce((s, r) => s + r.iterations, 0);
  const total_bytes = throughput.reduce((s, r) => s + r.size_bytes * r.iterations, 0);
  const fastest = latency.find((r) => computeStats(r.latencies_us).mean === min_mean);
  const lines = [
    "",
    "Summary:",
    `latency benchmarks:  ${total_ops} operations across ${latency.length} benchmarks`,
    `throughput benches:  ${total_tp_ops} operations, ${fmtSize(total_bytes)} total`,
    `fastest operation:   ${min_mean} us mean  (${fastest?.name})`,
    ""
  ];
  return lines.join(`
`);
}
async function cleanup(fs, hooks, db_name) {
  const sb = {
    size: 0,
    mode: 0,
    nlink: 0
  };
  const ret = await fs.stat("/__bench_file", sb);
  if (ret === 0)
    await fs.unlink("/__bench_file");
  await hooks.deleteDatabase(db_name);
}
return {
  cleanup,
  computeStats,
  fmtMBs,
  fmtOps,
  fmtSize,
  joinRow,
  lpad,
  pad,
  printLatencyTable,
  printSummary,
  printThroughputTable,
  runLatencyBenchmarks,
  runThroughputBenchmarks
};

//# debugId=9261F1E74329B08264756E2164756E21
//# sourceMappingURL=bench.umd.js.map

});
