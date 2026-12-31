// Compile-time proof that a documentation schema describes exactly what the code returns.
//
// Response schemas exist only for the OpenAPI document (clients generate their types from it),
// so nothing at runtime would notice if one drifted from the interface the service really
// returns. `assertSameShape<Equal<z.infer<typeof schema>, ServiceType>>()` fails to compile the
// moment the two differ in either direction: a missing field, an extra one, or a changed type.
export type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

export function assertSameShape<_Proof extends true>(): void {
  // Nothing to do at runtime: the type parameter is the check.
}
