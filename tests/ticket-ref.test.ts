import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ticketByRef } from '../src/lib/ticketRef';
import type { Ticket } from '../shared/contracts';

const ticket = (id: string, repository: string, number: number) => ({ id, repository, number } as unknown as Ticket);

test('a document link `owner/repo#123` or `repo#123` opens the ticket the Board keys by its GitHub id', () => {
  const tickets = [ticket('github:A', 'acme/api', 946), ticket('github:B', 'acme/web', 946), ticket('github:C', 'other/api', 12)];
  assert.equal(ticketByRef(tickets, 'acme/api#946')?.id, 'github:A');
  assert.equal(ticketByRef(tickets, 'ACME/API#946')?.id, 'github:A');
  assert.equal(ticketByRef(tickets, 'web#946')?.id, 'github:B');
  assert.equal(ticketByRef(tickets, 'api#12')?.id, 'github:C');
  assert.equal(ticketByRef([...tickets, ticket('github:D', 'zeta/api', 12)], 'api#12'), null, 'two repositories named api: no guess');
  assert.equal(ticketByRef(tickets, 'github:A'), null);
});
