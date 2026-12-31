/** The shapes that programs and commands share. */
import type { OperatorApi, OperatorOperation } from "@agent-access/client";

export interface Operator {
  /** The address it was reached at. People may know it by another: ask `server`. */
  readonly address: string;
  /** Fails with an `AccessError` that says what to do. */
  call<Name extends OperatorOperation>(
    operation: Name,
    input: OperatorApi[Name]["input"],
  ): Promise<OperatorApi[Name]["output"]>;
}

/** What Agent Access gives to a product that is connected. */
export interface Settings {
  AGENT_ACCESS_URL: string;
  AGENT_ACCESS_ID: string;
  AGENT_ACCESS_SECRET: string;
}

export interface Ensured {
  did: "connected" | "updated" | "replaced its secret" | "nothing";
  settings: Settings;
}
