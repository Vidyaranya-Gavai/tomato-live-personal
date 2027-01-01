import captured from './errors.json';

/**
 * A real error response captured from a running backend, by a one-off script: the status, the
 * headers that matter for errors, and the JSON body exactly as sent. They are the test input
 * for error parsing, so the tests check what the backend really says, not what we imagine.
 */
export interface ErrorFixture {
  name: string;
  method: string;
  path: string;
  status: number;
  headers: Record<string, string>;
  body: {
    error: {
      code: string;
      message: string;
      details?: Record<string, unknown>;
      request_id: string;
    };
  };
}

export const errorFixtures = captured as ErrorFixture[];

export function errorFixture(name: string): ErrorFixture {
  const found = errorFixtures.find((f) => f.name === name);
  if (!found) throw new Error(`no error fixture named ${name}`);
  return found;
}
