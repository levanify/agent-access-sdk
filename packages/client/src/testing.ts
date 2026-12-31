/**
 * Stands in for Agent Access in a project's own tests: several people, organizations, groups, agents
 * and invitations, in memory and without a server. It passes the same tests as the real ones. Never
 * for anything that runs, because whoever asks is signed in.
 */
import { type Controls, pretendPeople as pretend } from "./effect/testing.ts";
import { edge, promised } from "./promises.ts";
import type { People, ProjectOptions } from "./types.ts";

export type { Pretender } from "./effect/testing.ts";
export interface Pretend extends People, Controls {}

export function pretendPeople(options: ProjectOptions): Pretend {
  const stand = pretend(options);
  const { people, layer: _, calledBy: _by, calledByAgent: _agent, ...controls } = stand;
  return Object.defineProperty({ ...promised(people, edge()), ...controls }, "away", {
    // One and the same, whoever changes it.
    get: () => stand.away,
    set: (away: boolean) => {
      stand.away = away;
    },
    enumerable: true,
  });
}
