import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/app.setup.js';

// The frontends generate their API types from /docs-json, so the document must describe every request body
// and every success response, and every $ref in it must point at a schema that exists.

type Schema = { type?: string; $ref?: string; [key: string]: unknown };
type Operation = {
  requestBody?: { content?: Record<string, { schema?: Schema }> };
  responses?: Record<string, { content?: Record<string, { schema?: Schema }> }>;
};

// Routes whose success answer has no JSON body to describe.
const NO_BODY = new Set([
  'POST /api/riders/{id}/location 204',
  'POST /api/riders/{id}/offers/{offerId}/reject 204',
  'DELETE /api/restaurants/{id}/menu-items/{itemId} 204',
]);
// Served by Swagger itself; its body is this very document.
const SELF = 'GET /docs-json';

describe('OpenAPI document (e2e)', () => {
  let app: INestApplication<App>;
  let doc: { paths: Record<string, Record<string, Operation>>; components: { schemas: Record<string, Schema> } };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    doc = (await request(app.getHttpServer()).get('/docs-json').expect(200)).body;
  });

  afterAll(async () => {
    await app.close();
  });

  const operations = () =>
    Object.entries(doc.paths).flatMap(([path, methods]) =>
      Object.entries(methods).map(([method, op]) => ({ name: `${method.toUpperCase()} ${path}`, op })),
    );

  // A union (the sign-up body is one) has oneOf/anyOf/allOf instead of a top-level type.
  const isTyped = (schema: Schema | undefined) =>
    Boolean(schema && (schema.$ref || schema.type || schema.oneOf || schema.anyOf || schema.allOf));

  it('describes every JSON request body with a schema', () => {
    const missing = operations()
      .filter(({ op }) => op.requestBody)
      .filter(({ op }) => !isTyped(op.requestBody?.content?.['application/json']?.schema))
      .map(({ name }) => name);
    expect(missing).toEqual([]);
  });

  it('describes every success response with a schema', () => {
    const missing: string[] = [];
    for (const { name, op } of operations()) {
      if (name === SELF) continue;
      for (const [status, response] of Object.entries(op.responses ?? {})) {
        if (!status.startsWith('2') || NO_BODY.has(`${name} ${status}`)) continue;
        const schemas = Object.values(response.content ?? {}).map((content) => content.schema);
        if (schemas.length === 0 || !schemas.every(isTyped)) missing.push(`${name} ${status}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('names the shared shapes so clients can import them', () => {
    for (const name of ['Order', 'AuthResult', 'User', 'Offer', 'OfferList', 'SupportAnswer', 'DelayReport', 'TrackingState', 'TrackingEnd', 'Restaurant', 'RestaurantList', 'RestaurantWithMenu', 'MenuItem', 'MyRestaurants', 'OrderList', 'OrderListItem', 'OrderEvent', 'OrderEventList', 'MockCheckoutResult', 'RiderState', 'AdminRider', 'AdminRiderList', 'AdminOverview', 'DurationStat']) {
      expect(doc.components.schemas[name], name).toBeDefined();
    }
    expect(doc.paths['/api/orders/{id}'].get.responses?.['200'].content?.['application/json'].schema).toEqual({
      $ref: '#/components/schemas/Order',
    });
  });

  it('has no reference to a schema that does not exist', () => {
    const refs = new Set<string>();
    const walk = (value: unknown): void => {
      if (Array.isArray(value)) return value.forEach(walk);
      if (value && typeof value === 'object') {
        for (const [key, child] of Object.entries(value)) {
          if (key === '$ref' && typeof child === 'string') refs.add(child);
          else walk(child);
        }
      }
    };
    walk(doc);
    const dangling = [...refs].filter((ref) => !doc.components.schemas[ref.replace('#/components/schemas/', '')]);
    expect(dangling).toEqual([]);
  });

  it('documents the tracking messages with their real fields', () => {
    const state = doc.components.schemas.TrackingState as { required?: string[] };
    expect(state.required).toEqual(
      expect.arrayContaining(['order_id', 'status', 'rider_location', 'eta_seconds', 'phase', 'pickup', 'dropoff']),
    );
  });
});
