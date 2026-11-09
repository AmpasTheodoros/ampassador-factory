import type { ZodType } from "zod";
import type { LlmProvider, LlmRequest, LlmResult, StructuredResult } from "./llm";
import type { NetworkBrief, NetworkReader } from "./network";

/** Synthetic people only. Used by tests and by the e2e runtime, which is refused on Vercel. */
const at = (daysAgo: number, now: Date) => new Date(now.getTime() - daysAgo * 86_400_000).toISOString();

export function fixtureBriefs(now: Date): Record<string, NetworkBrief> {
  return {
    "fixture-elena": {
      person: {
        id: "fixture-elena",
        fullName: "Elena Example",
        firstName: "Elena",
        title: "Founder",
        organizationName: "Example Labs",
        targetTier: "A",
        relationshipStatus: "met",
      },
      why: null,
      goal: null,
      facts: [
        { id: "f1", kind: "they_asked", fact: "Elena asked for the workshop outline after the panel." },
        { id: "f2", kind: "they_offered", fact: "May introduce a partner; company name transcription uncertain." },
      ],
      history: [
        {
          at: at(30, now),
          type: "call",
          summary: "Discussed the onboarding workflow and the workshop outline.",
          nextStep: "Send the outline.",
        },
      ],
      commitments: [{ id: "c1", owes: "you", what: "Send Elena the workshop outline", dueDate: null, urgency: "open" }],
      openActions: [{ id: "a1", title: "Send Elena the workshop outline", dueDate: null }],
      nextMove: { move: "Send Elena the workshop outline", why: "Already on the action list.", urgency: "now", source: "action" },
    },
    "fixture-marco": {
      person: {
        id: "fixture-marco",
        fullName: "Marco Sample",
        firstName: "Marco",
        title: "COO",
        organizationName: "Sample Ltd",
        targetTier: "B",
        relationshipStatus: "warm",
      },
      why: "Could sponsor a pilot.",
      goal: "A scoped pilot",
      facts: [{ id: "f3", kind: "interest", fact: "Marco cares about reducing manual reporting." }],
      history: [{ at: at(2, now), type: "meeting", summary: "Walked through the reporting process.", nextStep: "Propose a scope." }],
      commitments: [{ id: "c2", owes: "them", what: "Marco will share a sample report", dueDate: null, urgency: "open" }],
      openActions: [],
      nextMove: { move: "Wait for the sample report", why: "They owe the next step.", urgency: "soon", source: "commitment" },
    },
    "fixture-empty": {
      person: { id: "fixture-empty", fullName: "Nora Blank", firstName: "Nora" },
      facts: [],
      history: [],
      commitments: [],
      openActions: [],
      nextMove: null,
    },
  };
}

export function fixtureReader(now = new Date()): NetworkReader {
  const briefs = fixtureBriefs(now);
  const source = (tool: string, recordIds: string[] = []) => ({
    system: "networkradar-fixture",
    tool,
    retrievedAt: now.toISOString(),
    recordIds,
  });
  return {
    async getTodayActions(limit) {
      const data = [
        {
          id: "act-elena",
          title: "prepare_material: Elena Example",
          reason: "You promised: Send Elena the workshop outline",
          expectedOutcome: "Send Elena the workshop outline",
          due: at(5, now),
          person: "Elena Example",
          organization: "Example Labs",
          score: 90,
          confidence: 0.5,
          eligibleBecause: "A promise of mine is open.",
        },
        {
          id: "act-marco",
          title: "meeting_prep: Marco Sample",
          reason: "Recent positive meeting",
          person: "Marco Sample",
          organization: "Sample Ltd",
          score: 60,
          confidence: 0.8,
          eligibleBecause: "Live commercial work.",
        },
        {
          id: "act-ghost",
          title: "linkedin_message: Ghost Person",
          reason: "New prospect",
          person: "Ghost Person",
          score: 20,
          confidence: 0.25,
          eligibleBecause: "A qualified new prospect.",
        },
      ];
      return {
        data: data.slice(0, limit),
        source: source(
          "get_today_actions",
          data.map((d) => d.id),
        ),
      };
    },
    async searchPeople({ query }) {
      const data = Object.entries(briefs)
        .filter(([, b]) => b.person.fullName!.toLowerCase().includes(query.toLowerCase()))
        .map(([id, b]) => ({ id, name: b.person.fullName! }));
      return {
        data,
        source: source(
          "search_people",
          data.map((d) => d.id),
        ),
      };
    },
    async getRelationshipBrief(personId) {
      const data = briefs[personId];
      if (!data) throw Object.assign(new Error("No such person"), { code: "tool_error" });
      return { data, source: source("get_relationship_brief", [personId]) };
    },
  };
}

/** Clearly not a model. Its label appears wherever provenance is shown. */
export const fixtureModel: LlmProvider = {
  id: "test-fake",
  modelLabel: "test-fake-model (not a real model)",
  location: "cloud",
  pricing: { eurPerMIn: 1, eurPerMOut: 1, estimated: false },
  async complete(): Promise<LlmResult> {
    throw new Error("not used");
  },
  async structured<T>(req: LlmRequest, schema: ZodType<T>): Promise<StructuredResult<T>> {
    const first = /first_name="([^"]*)"/.exec(req.user)?.[1] ?? "there";
    const cited = /<entry id="([^"]+)"/.exec(req.user)?.[1] ?? "owner_note";
    const value = schema.parse({
      body: `Hi ${first}, this is fixture text from the test model, based on the record of our last conversation.`,
      confidence: 0.4,
      uncertainties: ["Fixture output: nothing here came from a real model."],
      factsUsed: [cited],
    });
    return { value, tokensIn: 100, tokensOut: 30, costEur: 0.00013 };
  },
};
