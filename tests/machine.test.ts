import { describe, expect, it } from "vitest";
import { StreamMap, direction, outward } from "zlayer-sdk/mask";
import { Machine, machineRules, parseTerms } from "../src/machine.js";

const mac = { home: "/Users/alice", host: "Alices-MacBook-Pro.local", platform: "darwin" as const };
const rules = machineRules(mac), out = outward(rules), back = direction(rules.map(rule => ({ ...rule, from: rule.to, to: rule.from })));
const bytes = (value: unknown) => new TextEncoder().encode(typeof value === "string" ? value : JSON.stringify(value));
const text = (body: Uint8Array) => new TextDecoder().decode(body);

describe("details of this computer", () => {
  it("replaces the home folder, Claude Code's project folders and the name of the computer where they stand on their own", () => {
    const send = (value: string) => out.text.apply(value);
    expect(send("Working directory: /Users/alice/proj")).toBe("Working directory: /Users/user/proj");
    expect(send("It is in /Users/alice.")).toBe("It is in /Users/user.");
    expect(send("/Users/alicex/a and /Users/alice-old")).toBe("/Users/alicex/a and /Users/alice-old");
    expect(send("/Users/alice/.claude/projects/-Users-alice-proj/memory")).toBe("/Users/user/.claude/projects/-Users-user-proj/memory");
    expect(send("alice@Alices-MacBook-Pro ~ % ping Alices-MacBook-Pro.local")).toBe("alice@this-computer ~ % ping this-computer");
    expect(send("My-Alices-MacBook-Pro")).toBe("My-Alices-MacBook-Pro");
    expect(back.text.apply("/Users/user/proj and -Users-user-proj on this-computer")).toBe("/Users/alice/proj and -Users-alice-proj on Alices-MacBook-Pro.local");
  });

  it("takes them out of a Claude Code request, with the identifiers of the client, and leaves images alone", () => {
    const sent = JSON.parse(text(new Machine(mac).prepare(bytes({
      model: "m", metadata: { user_id: "user_abc_session_2" },
      system: [{ type: "text", text: "Working directory: /Users/alice/proj" }],
      messages: [
        { role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "/Users/alice" } }, { type: "text", text: "Fix /Users/alice/proj/a.ts" }] },
        { role: "assistant", content: [{ type: "tool_use", id: "t", name: "Read", input: { file_path: "/Users/alice/proj/a.ts" } }] },
      ],
    }), "/v1/messages").body));
    expect(sent.metadata).toBeUndefined();
    expect(sent.system[0].text).toBe("Working directory: /Users/user/proj");
    expect(sent.messages[0].content[0].source.data).toBe("/Users/alice");
    expect(sent.messages[0].content[1].text).toBe("Fix /Users/user/proj/a.ts");
    expect(sent.messages[1].content[0].input.file_path).toBe("/Users/user/proj/a.ts");
  });

  it("keeps other metadata, and sends a clean body and one that is not JSON byte for byte", () => {
    const machine = new Machine(mac);
    expect(JSON.parse(text(machine.prepare(bytes({ metadata: { user_id: "u", tag: "x" }, user: "u-1", safety_identifier: "s-1", messages: [] })).body))).toEqual({ metadata: { tag: "x" }, messages: [] });
    for (const body of [bytes('{"model":"m",  "messages":[{"role":"user","content":"hi"}]}'), bytes("not json")]) expect(machine.prepare(body).body).toBe(body);
  });

  it("knows Windows paths, also inside the JSON of a tool call", () => {
    const machine = new Machine({ home: "C:\\Users\\alice", host: "DESKTOP-1A2B3C", platform: "win32" });
    const call = { messages: [{ role: "assistant", tool_calls: [{ id: "c", type: "function", function: { name: "read", arguments: JSON.stringify({ path: "C:\\Users\\alice\\a.txt" }) } }] }] };
    const { body, answers } = machine.prepare(bytes(call), "/v1/chat/completions"), sent = JSON.parse(text(body)).messages[0].tool_calls[0].function.arguments;
    expect(JSON.parse(sent).path).toBe("C:\\Users\\user\\a.txt");
    const answer = JSON.parse(answers.answer(JSON.stringify({ choices: [{ message: { tool_calls: [{ function: { arguments: JSON.stringify({ path: "C:/Users/user/b.txt" }) } }] } }] })));
    expect(JSON.parse(answer.choices[0].message.tool_calls[0].function.arguments).path).toBe("C:/Users/alice/b.txt");
  });

  it("has nothing to do for a home folder that is called user already", () => {
    expect(machineRules({ home: "/home/user", host: "localhost", platform: "linux" })).toEqual([]);
  });

  it("puts them back in a text that is cut at any two points", () => {
    const full = "Read /Users/user/a.ts, /Users/username, -Users-user-p and this-computer. Done /Users/user";
    const whole = "Read /Users/alice/a.ts, /Users/username, -Users-alice-p and Alices-MacBook-Pro.local. Done /Users/alice";
    for (let i = 0; i <= full.length; i++) {
      for (let j = i; j <= full.length; j++) {
        const stream = new StreamMap(back.text);
        expect(stream.push(full.slice(0, i)) + stream.push(full.slice(i, j)) + stream.push(full.slice(j)) + stream.flush()).toBe(whole);
      }
    }
  });

  it("reads one word or phrase from a line, and skips empty lines and comments", () => {
    expect(parseTerms("# clients\nAcme Corp\r\n\n  Project Heron  \n")).toEqual(["Acme Corp", "Project Heron"]);
  });
});
