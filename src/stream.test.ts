import { describe, expect, it, vi } from "vitest";
import { AbortError, AuthError, TimeoutError } from "./errors";
import { streamEvents, type StreamEvent } from "./stream";

const config = { apiKey: "k", baseUrl: "https://api.test", product: "hiro-console" };

function sseResponse(chunks: string[]): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, { status: 200 });
}

async function collect(fetchMock: ReturnType<typeof vi.fn>): Promise<StreamEvent[]> {
  const seen: StreamEvent[] = [];
  for await (const event of streamEvents("/v1/agent/stream", {}, { ...config, fetch: fetchMock })) {
    seen.push(event);
  }
  return seen;
}

describe("streamEvents", () => {
  it("reads the API's named events, not a type field in the payload", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      sseResponse([
        'event: token\r\ndata: {"text":"He"}\r\n\r\n',
        'event: token\r\ndata: {"text":"llo"}\r\n\r\n',
        'event: result\r\ndata: {"status":"completed","output":{"answer":"Hello"}}\r\n\r\n',
        "event: done\r\ndata: {}\r\n\r\n",
      ])
    );
    const seen = await collect(fetchMock);
    expect(seen.map((entry) => entry.event)).toEqual(["token", "token", "result", "done"]);
    expect(seen[0]?.data).toMatchObject({ text: "He" });
  });

  it("survives an event split across two chunks", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(sseResponse(["event: token\r\ndata: {\"te", 'xt":"hi"}\r\n\r\n']));
    const seen = await collect(fetchMock);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ event: "token", data: { text: "hi" } });
  });

  it("accepts a bare-newline separator as well as the server's CRLF", async () => {
    const fetchMock = vi.fn().mockResolvedValue(sseResponse(['event: token\ndata: {"text":"n"}\n\n']));
    const seen = await collect(fetchMock);
    expect(seen).toEqual([{ event: "token", data: { text: "n" } }]);
  });

  it("drops the keep-alive ping comments the server interleaves", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        sseResponse([": ping - 2026-07-31\r\n\r\n", 'event: token\r\ndata: {"text":"a"}\r\n\r\n'])
      );
    const seen = await collect(fetchMock);
    expect(seen).toHaveLength(1);
  });

  it("flushes a trailing event the server never terminated", async () => {
    const fetchMock = vi.fn().mockResolvedValue(sseResponse(['event: done\r\ndata: {}']));
    const seen = await collect(fetchMock);
    expect(seen.map((entry) => entry.event)).toEqual(["done"]);
  });

  it("parses a tool frame with the server's exact field set", async () => {
    const data = {
      id: "t1",
      name: "search_docs",
      title: "Searching the docs",
      phase: "start",
      status: null,
      parent_id: null,
      duration_ms: null,
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValue(sseResponse([`event: tool\r\ndata: ${JSON.stringify(data)}\r\n\r\n`]));
    const seen = await collect(fetchMock);
    expect(seen).toEqual([{ event: "tool", data }]);
  });

  it("parses a thinking frame in the server's corrected shape", async () => {
    const data = { id: "th1", label: "Worked out the next step", duration_ms: 420, parent_id: null };
    const fetchMock = vi
      .fn()
      .mockResolvedValue(sseResponse([`event: thinking\r\ndata: ${JSON.stringify(data)}\r\n\r\n`]));
    const seen = await collect(fetchMock);
    expect(seen).toEqual([{ event: "thinking", data }]);
  });

  it("parses reasoning and suggestions frames", async () => {
    const reasoning = { id: "r1", text: "Considering the question" };
    const suggestions = { items: ["Tell me more", "Show an example"] };
    const fetchMock = vi.fn().mockResolvedValue(
      sseResponse([
        `event: reasoning\r\ndata: ${JSON.stringify(reasoning)}\r\n\r\n`,
        `event: suggestions\r\ndata: ${JSON.stringify(suggestions)}\r\n\r\n`,
      ])
    );
    const seen = await collect(fetchMock);
    expect(seen).toEqual([
      { event: "reasoning", data: reasoning },
      { event: "suggestions", data: suggestions },
    ]);
  });

  it("raises the pre-stream HTTP failure as a typed error", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: { code: "forbidden", message: "Wrong product." } }), {
        status: 403,
      })
    );
    await expect(collect(fetchMock)).rejects.toBeInstanceOf(AuthError);
  });

  /**
   * I3: CRLF is the only separator sse-starlette sends, and a chunk may end between
   * its CR and LF. Normalising per chunk turns that pair into two newlines, which
   * manufactures a frame boundary and drops the `event:` name that preceded it.
   */
  it("keeps the event name when a chunk boundary splits a CRLF", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(sseResponse(["event: result\r", '\ndata: {"status":"completed"}\r\n\r\n']));
    const seen = await collect(fetchMock);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.event).toBe("result");
  });

  it("keeps the name when the split lands between the two CRLFs of a boundary", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        sseResponse([
          'event: token\r\ndata: {"text":"a"}\r\n\r',
          '\nevent: result\r\ndata: {"status":"completed"}\r\n\r\n',
        ])
      );
    const seen = await collect(fetchMock);
    expect(seen.map((entry) => entry.event)).toEqual(["token", "result"]);
  });

  it("delivers a whole run one byte at a time", async () => {
    const raw =
      'event: token\r\ndata: {"text":"hi"}\r\n\r\nevent: result\r\ndata: {"status":"completed"}\r\n\r\n';
    const fetchMock = vi.fn().mockResolvedValue(sseResponse([...raw]));
    const seen = await collect(fetchMock);
    expect(seen.map((entry) => entry.event)).toEqual(["token", "result"]);
  });

  /** I4: `break` unwinds the generator, and without a cancel the socket stays open. */
  it("releases the response body when the consumer stops early", async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('event: token\r\ndata: {"text":"a"}\r\n\r\n'));
      },
      cancel() {
        cancelled = true;
      },
    });
    const fetchMock = vi.fn().mockResolvedValue(new Response(stream, { status: 200 }));

    for await (const event of streamEvents("/v1/agent/stream", {}, { ...config, fetch: fetchMock })) {
      expect(event.event).toBe("token");
      break;
    }
    expect(cancelled).toBe(true);
  });

  it("asks for an event stream and authenticates", async () => {
    const fetchMock = vi.fn().mockResolvedValue(sseResponse(["event: done\r\ndata: {}\r\n\r\n"]));
    await collect(fetchMock);
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const headers = init.headers as Record<string, string>;
    expect(headers.Accept).toBe("text/event-stream");
    expect(headers.Authorization).toBe("Bearer k");
    expect(init.method).toBe("POST");
  });
});

/**
 * M14: a stalled SSE connection used to hang forever, with no timeout and no signal.
 *
 * The timeout is on idle rather than elapsed time: a long agent run legitimately
 * streams for minutes, so only a silent gap says the connection is dead.
 */
describe("a stream that stops arriving", () => {
  /** One frame, then silence — the shape of a server that stopped writing. */
  function stallingResponse(): { response: Response; cancelled: () => boolean } {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('event: token\r\ndata: {"text":"a"}\r\n\r\n'));
      },
      cancel() {
        cancelled = true;
      },
    });
    return { response: new Response(stream, { status: 200 }), cancelled: () => cancelled };
  }

  it("gives up after the idle timeout rather than waiting forever", async () => {
    const { response, cancelled } = stallingResponse();
    const fetchMock = vi.fn().mockResolvedValue(response);
    const seen: StreamEvent[] = [];

    const read = async (): Promise<void> => {
      for await (const event of streamEvents(
        "/v1/agent/stream",
        {},
        { ...config, fetch: fetchMock },
        { timeoutMs: 10 }
      )) {
        seen.push(event);
      }
    };

    await expect(read()).rejects.toBeInstanceOf(TimeoutError);
    expect(seen).toHaveLength(1);
    expect(cancelled()).toBe(true);
  });

  it("measures the gap between frames, not the whole run", async () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        for (let index = 0; index < 4; index += 1) {
          await new Promise((resolve) => setTimeout(resolve, 8));
          controller.enqueue(encoder.encode(`event: token\r\ndata: {"text":"${index}"}\r\n\r\n`));
        }
        controller.close();
      },
    });
    const fetchMock = vi.fn().mockResolvedValue(new Response(stream, { status: 200 }));

    const seen: StreamEvent[] = [];
    for await (const event of streamEvents(
      "/v1/agent/stream",
      {},
      { ...config, fetch: fetchMock },
      { timeoutMs: 25 }
    )) {
      seen.push(event);
    }
    expect(seen).toHaveLength(4);
  });

  it("stops on the caller's signal, and says it was cancelled rather than timed out", async () => {
    const { response, cancelled } = stallingResponse();
    const fetchMock = vi.fn().mockResolvedValue(response);
    const controller = new AbortController();

    const read = async (): Promise<void> => {
      for await (const event of streamEvents(
        "/v1/agent/stream",
        {},
        { ...config, fetch: fetchMock },
        { signal: controller.signal, timeoutMs: 60_000 }
      )) {
        expect(event.event).toBe("token");
        controller.abort();
      }
    };

    await expect(read()).rejects.toBeInstanceOf(AbortError);
    expect(cancelled()).toBe(true);
  });
});

describe("streamEvents transport", () => {
  it("hands the request a signal, so the socket itself is torn down", async () => {
    const fetchMock = vi.fn().mockResolvedValue(sseResponse(["event: done\r\ndata: {}\r\n\r\n"]));
    await collect(fetchMock);
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });
});
