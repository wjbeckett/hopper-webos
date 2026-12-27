import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../types";
import { ApiError } from "./errors";
import { mintPlaybackControlTicket } from "./playback";
import { connectPlaybackControl, type ControlCommand, type ControlReply } from "./playbackControlSocket";

vi.mock("./playback", () => ({ mintPlaybackControlTicket: vi.fn() }));

const mint = vi.mocked(mintPlaybackControlTicket);
const session = { serverUrl: "https://silo.test" } as Session;
const ticket = { ticket: "T1", protocol: "silo.playback-control.v2", max_connection_seconds: 100 };

class FakeSocket {
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: Array<Record<string, unknown>> = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string, readonly protocols: string[]) { FakeSocket.all.push(this); }
  send(data: string) { this.sent.push(JSON.parse(data)); }
  open() { this.readyState = 1; this.onopen?.(); }
  close() { this.readyState = 3; this.onclose?.(); }
  receive(frame: unknown) { this.onmessage?.({ data: JSON.stringify(frame) }); }
}

const command = (name: string, over: object = {}) => ({ type: "command", command_id: `c-${name}`, session_id: "S1", name, issued_by: { kind: "admin" }, payload: {}, ...over });

beforeEach(() => {
  vi.useFakeTimers();
  FakeSocket.all = [];
  mint.mockReset().mockResolvedValue(ticket);
  vi.stubGlobal("WebSocket", FakeSocket);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

async function connect(reply: ControlReply = { status: "completed" }) {
  const onCommand = vi.fn<(command: ControlCommand) => ControlReply>(() => reply);
  const onEvent = vi.fn();
  const onPausedTimeout = vi.fn();
  const close = connectPlaybackControl(session, "S1", { onCommand, onEvent, onPausedTimeout });
  await vi.advanceTimersByTimeAsync(0);
  return { close, onCommand, onEvent, onPausedTimeout, socket: FakeSocket.all[0] };
}

describe("the playback control socket (#515)", () => {
  it("offers the ticket as a subprotocol and says hello", async () => {
    const { socket } = await connect();
    expect(socket.url).toBe("wss://silo.test/api/v2/playback/sessions/S1/control/ws");
    expect(socket.protocols).toEqual(["silo.playback-control.v2", "silo.ticket.T1"]);
    socket.open();
    expect(socket.sent[0]).toMatchObject({ type: "hello", session_id: "S1", client: { name: "hopper" }, capabilities: { commands: expect.arrayContaining(["pause", "unpause", "display_message", "stop"]) } });
  });

  it("acks and answers a command before acting on it, once", async () => {
    let answered = 0;
    let socket!: FakeSocket;
    const connected = await connect({ status: "completed", apply: () => { answered = socket.sent.length; } });
    socket = connected.socket;
    socket.open();
    socket.receive(command("pause"));
    socket.receive(command("pause"));
    expect(connected.onCommand).toHaveBeenCalledTimes(1);
    expect(connected.onCommand).toHaveBeenCalledWith({ commandId: "c-pause", name: "pause", issuedBy: "admin", payload: {} });
    expect(socket.sent.slice(1)).toEqual([
      { type: "ack", command_id: "c-pause", session_id: "S1", status: "accepted" },
      { type: "result", command_id: "c-pause", session_id: "S1", status: "completed" }
    ]);
    expect(answered).toBe(3);
  });

  it("passes events on and ignores another session's frames", async () => {
    const { socket, onCommand, onEvent } = await connect();
    socket.open();
    socket.receive(command("pause", { session_id: "S2" }));
    socket.receive({ type: "event", session_id: "S1", name: "markers_updated", payload: { file_id: 1 } });
    socket.onmessage?.({ data: "not json" });
    expect(onCommand).not.toHaveBeenCalled();
    expect(onEvent).toHaveBeenCalledWith("markers_updated", { file_id: 1 });
  });

  it("connects again with a new ticket, more slowly each time, until closed", async () => {
    const { socket, close } = await connect();
    socket.open();
    socket.close();
    await vi.advanceTimersByTimeAsync(500);
    expect(FakeSocket.all).toHaveLength(2);
    FakeSocket.all[1].close();
    await vi.advanceTimersByTimeAsync(999);
    expect(FakeSocket.all).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeSocket.all).toHaveLength(3);
    close();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeSocket.all).toHaveLength(3);
  });

  it("closes at the ticket's longest connection", async () => {
    const { socket } = await connect();
    socket.open();
    await vi.advanceTimersByTimeAsync(100_000);
    expect(socket.readyState).toBe(3);
  });

  it("stops for an ended session, and reports a pause that timed out", async () => {
    mint.mockRejectedValue(new ApiError({ path: "/x", status: 410, code: "playback_session_paused_timeout" }));
    const { onPausedTimeout } = await connect();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(mint).toHaveBeenCalledTimes(1);
    expect(onPausedTimeout).toHaveBeenCalledTimes(1);
  });

  it("waits as long as the server asks after a refusal", async () => {
    mint.mockRejectedValueOnce(new ApiError({ path: "/x", status: 503, retryAfterSeconds: 5 }));
    await connect();
    await vi.advanceTimersByTimeAsync(4_999);
    expect(mint).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(mint).toHaveBeenCalledTimes(2);
  });

  it("doesn't reconnect after an administrator's terminate", async () => {
    const { socket } = await connect();
    socket.open();
    socket.receive(command("terminate"));
    socket.close();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeSocket.all).toHaveLength(1);
  });
});
