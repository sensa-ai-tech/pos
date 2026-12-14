/**
 * Tenant Reference ID Tests
 *
 * Targets: writes that reference another tenant's rows
 * Files under test:
 *   - src/app/api/orders/route.ts (POST: customerId must belong to the tenant)
 *   - src/app/api/products/route.ts (POST: categoryId must belong to the tenant)
 *
 * Calls the real route handlers against an isolated test DB; the session is
 * mocked as tenant-a.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { NextRequest } from 'next/server';
import { eq } from 'drizzle-orm';
import * as schema from '@/db/schema';
import type { TestDbContext } from './helpers/test-db';

const holder = vi.hoisted(() => ({ ctx: undefined as TestDbContext | undefined }));

vi.mock('@/db', async () => {
  const { createTestDb } = await import('./helpers/test-db');
  holder.ctx = createTestDb('tenant-reference-ids');
  return { db: holder.ctx.db, sqlite: holder.ctx.sqlite };
});

vi.mock('@/lib/tenant-context', () => ({
  getTenantId: async () => 'tenant-a',
  validateTenant: (tenantId: string) => ({ id: tenantId }),
}));

vi.mock('@/lib/kitchen-helper', () => ({
  createKitchenOrderIfEnabled: () => undefined,
}));

const { POST: createOrder } = await import('@/app/api/orders/route');
const { POST: createProduct } = await import('@/app/api/products/route');
const { seedTwoTenants } = await import('./helpers/test-db');

function jsonRequest(url: string, body: unknown): NextRequest {
  return new NextRequest(url, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });
}

beforeAll(() => {
  const db = holder.ctx!.db;
  const { now } = seedTwoTenants(db);
  db.insert(schema.customers).values([
    { id: 'cust-a1', tenantId: 'tenant-a', name: 'A Customer', createdAt: now },
    { id: 'cust-b1', tenantId: 'tenant-b', name: 'B Customer', createdAt: now },
  ]).run();
  db.insert(schema.categories).values([
    { id: 'cat-a1', tenantId: 'tenant-a', name: 'A Category' },
    { id: 'cat-b1', tenantId: 'tenant-b', name: 'B Category' },
  ]).run();
});

afterAll(() => holder.ctx?.cleanup());

describe('Tenant reference IDs — orders and products', () => {
  it('TR-01: 建單帶別家店的 customerId 回 400，不寫入', async () => {
    const db = holder.ctx!.db;
    const before = db.select().from(schema.orders).all().length;

    const res = await createOrder(jsonRequest('http://localhost/api/orders', {
      items: [{ productId: 'prod-a1', quantity: 1 }],
      paymentMethod: 'cash',
      customerId: 'cust-b1',
    }));

    expect(res.status).toBe(400);
    expect(db.select().from(schema.orders).all().length).toBe(before);
    const product = db.select().from(schema.products).where(eq(schema.products.id, 'prod-a1')).get();
    expect(product!.stockQuantity).toBe(50);
  });

  it('TR-02: 建單帶不存在的 customerId 回 400', async () => {
    const res = await createOrder(jsonRequest('http://localhost/api/orders', {
      items: [{ productId: 'prod-a1', quantity: 1 }],
      paymentMethod: 'cash',
      customerId: 'cust-missing',
    }));
    expect(res.status).toBe(400);
  });

  it('TR-03: 建單帶自己店的 customerId 照常成功', async () => {
    const res = await createOrder(jsonRequest('http://localhost/api/orders', {
      items: [{ productId: 'prod-a1', quantity: 1 }],
      paymentMethod: 'cash',
      customerId: 'cust-a1',
    }));
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.customerId).toBe('cust-a1');
    expect(body.tenantId).toBe('tenant-a');
  });

  it('TR-04: 建商品帶別家店的 categoryId 回 400，不寫入', async () => {
    const db = holder.ctx!.db;
    const res = await createProduct(jsonRequest('http://localhost/api/products', {
      name: 'Cross Tenant Product',
      price: 100,
      categoryId: 'cat-b1',
    }));

    expect(res.status).toBe(400);
    const rows = db.select().from(schema.products)
      .where(eq(schema.products.name, 'Cross Tenant Product'))
      .all();
    expect(rows.length).toBe(0);
  });

  it('TR-05: 建商品帶自己店的 categoryId 或不帶分類都照常成功', async () => {
    const withCategory = await createProduct(jsonRequest('http://localhost/api/products', {
      name: 'Own Category Product',
      price: 100,
      categoryId: 'cat-a1',
    }));
    expect(withCategory.status).toBe(201);
    expect((await withCategory.json()).categoryId).toBe('cat-a1');

    const withoutCategory = await createProduct(jsonRequest('http://localhost/api/products', {
      name: 'No Category Product',
      price: 100,
    }));
    expect(withoutCategory.status).toBe(201);
  });
});
