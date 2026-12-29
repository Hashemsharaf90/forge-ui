import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { EventEmitter } from "events";
import { AgentWorkerPool } from "../AgentWorkerPool";

vi.mock("../../../utils/logger", () => ({
  getLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

const mockWorkers: any[] = [];
let spawnFactory: (id: string, index: number) => Promise<void> = async () => {};

vi.mock("../AgentWorker", () => ({
  AgentWorker: class MockAgentWorker extends EventEmitter {
    id: string;
    pid = 1000;
    status = "idle";
    spawn: ReturnType<typeof vi.fn>;
    terminate = vi.fn(async () => {});
    execute = vi.fn(async () => {});
    getInfo() {
      return { id: this.id, pid: this.pid, status: this.status };
    }
    constructor(id: string) {
      super();
      this.id = id;
      const idx = mockWorkers.length;
      this.spawn = vi.fn(() => spawnFactory(id, idx));
      mockWorkers.push(this);
    }
  },
}));

describe("AgentWorkerPool early dispatch and start timeout (#150)", () => {
  beforeEach(() => {
    mockWorkers.length = 0;
    spawnFactory = async () => {};
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("dispatches a queued task as soon as the first worker starts without waiting for the second", async () => {
    const resolvers: Array<() => void> = [];
    spawnFactory = () =>
      new Promise<void>((resolve) => {
        resolvers.push(resolve);
      });

    const pool = new AgentWorkerPool({
      initialWorkers: 2,
      minWorkers: 1,
      maxWorkers: 2,
      workerStartTimeout: 5000,
    });

    const initPromise = pool.initialize();
    expect(mockWorkers).toHaveLength(2);
    expect(resolvers).toHaveLength(2);

    const taskId = await pool.submitTask({
      type: "claude-code",
      priority: "medium",
      command: "echo hi",
    });

    expect(pool.getTaskStatus(taskId)).toBe("queued");

    // First worker finishes starting while second is still hung.
    resolvers[0]();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(mockWorkers[0].execute).toHaveBeenCalledTimes(1);
    expect(pool.getTaskStatus(taskId)).toBe("running");

    resolvers[1]();
    await initPromise;
    await pool.shutdown();
  });

  it("times out a hung worker spawn using workerStartTimeout", async () => {
    vi.useFakeTimers();
    spawnFactory = () => new Promise<void>(() => {});

    const pool = new AgentWorkerPool({
      initialWorkers: 1,
      minWorkers: 1,
      maxWorkers: 1,
      workerStartTimeout: 250,
    });

    const initPromise = pool.initialize();
    expect(mockWorkers).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(250);
    await initPromise;

    expect(mockWorkers[0].terminate).toHaveBeenCalledTimes(1);
    expect(pool.getAllWorkers()).toHaveLength(0);
    expect(pool.getStatus().status).toBe("degraded");

    await pool.shutdown();
  });
});
