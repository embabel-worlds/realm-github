/**
 * Stands in for `@embabel/realm-types`, which the host provides when it builds and runs
 * `wasm/handlers.ts`. The type check and the tests resolve that import here (tsconfig.json and
 * vitest.config.ts), so neither needs the host.
 */

/** One node a graph walk reached. */
export interface NeighborNode {
  id: string;
  label: string;
  name?: string;
  hops: number;
  relPath?: string[];
}

/** The base of a realm's types: the object's id, its gateway and the graph walk every type inherits. */
export abstract class Entity {
  declare id: string;
  protected declare readonly gateway: any;

  neighbors(args?: { hops?: number; relTypes?: string; limit?: number }): Promise<NeighborNode[]> {
    return this.gateway.kg.neighbors({ id: this.id, ...args });
  }
}

/** An instance with its fields set and `gateway` injected, as the host builds one before a call. */
export function entityForTest<T extends Entity>(type: new () => T, fields: Partial<T>, gateway: object): T {
  const entity = Object.assign(new type(), fields);
  Object.defineProperty(entity, "gateway", { value: gateway });
  return entity;
}

/** The shape of the gateway a test hands a verb: one object of operations per namespace. */
export type GenericGatewayContext = Record<string, any>;

/** A gateway for a test, typed as the full surface. A method it doesn't have throws when called. */
export function mockGateway<T = GenericGatewayContext>(impl: object): T {
  return impl as T;
}
