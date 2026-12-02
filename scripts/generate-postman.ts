import fs from 'node:fs/promises';
import path from 'node:path';
import { REPO_ROOT } from '../api/src/config.js';

function item(name: string, method: string, urlPath: string, body?: unknown, headers: Array<{ key: string; value: string }> = []) {
  return {
    name,
    request: {
      method,
      header: [
        { key: 'Authorization', value: 'Bearer {{accessToken}}' },
        ...(body !== undefined ? [{ key: 'Content-Type', value: 'application/json' }] : []),
        ...headers,
      ],
      url: {
        raw: `{{baseUrl}}${urlPath}`,
        host: ['{{baseUrl}}'],
        path: urlPath.replace(/^\//, '').split('/'),
      },
      ...(body !== undefined
        ? { body: { mode: 'raw', raw: JSON.stringify(body, null, 2) } }
        : {}),
    },
  };
}

async function main() {
  const collection = {
    info: {
      name: 'ClientSphere Enterprise CRM API',
      schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
      description: 'Generated from ClientSphere OpenAPI contract.',
    },
    variable: [
      { key: 'baseUrl', value: 'http://localhost:4000/api/v1' },
      { key: 'accessToken', value: '' },
      { key: 'captureKey', value: 'cs_live_seed_key_001' },
    ],
    item: [
      {
        name: 'Auth',
        item: [
          {
            name: 'Login',
            request: {
              method: 'POST',
              header: [{ key: 'Content-Type', value: 'application/json' }],
              url: { raw: '{{baseUrl}}/auth/login', host: ['{{baseUrl}}'], path: ['auth', 'login'] },
              body: {
                mode: 'raw',
                raw: JSON.stringify({ email: 'emea.rep1@clientsphere.local', password: 'ClientSphere!2026' }, null, 2),
              },
            },
          },
          item('Refresh Token', 'POST', '/auth/refresh', { refreshToken: '{{refreshToken}}' }),
          item('Current User (/me)', 'GET', '/auth/me'),
        ],
      },
      {
        name: 'Leads & Contacts & Companies',
        item: [
          item('List Leads', 'GET', '/leads?limit=25'),
          item('Create Lead', 'POST', '/leads', { firstName: 'Clara', lastName: 'Vance', email: 'clara.pm@example.com', companyName: 'Northstar' }),
          item('Convert Lead', 'POST', '/leads/{{leadId}}/convert', { createOpportunity: true, amount: '35000.00' }),
          item('List Contacts', 'GET', '/contacts?limit=25'),
          item('Switch Primary Company', 'PATCH', '/contacts/{{contactId}}/companies/{{companyId}}/primary'),
          item('Merge Contacts', 'POST', '/contacts/{{contactId}}/merge', { sourceContactId: '{{sourceContactId}}' }),
          item('List Companies', 'GET', '/companies?limit=25'),
        ],
      },
      {
        name: 'Opportunities & Pipeline',
        item: [
          item('Kanban Board', 'GET', '/opportunities/kanban'),
          item('Move Stage', 'POST', '/opportunities/{{opportunityId}}/stage', { toStageId: '{{toStageId}}', version: 1 }, [{ key: 'If-Match', value: '1' }]),
          item('Add Collaborator', 'POST', '/opportunities/{{opportunityId}}/collaborators', { userId: '{{userId}}' }),
        ],
      },
      {
        name: 'Activities & Imports & Automation',
        item: [
          item('List Activities', 'GET', '/activities'),
          item('Log Activity', 'POST', '/activities', { type: 'task', subject: 'Follow up', contactId: '{{contactId}}' }),
          item('Upload CSV Import', 'POST', '/imports/upload', { filename: 'sample.csv', csvText: 'first_name,last_name,email\nJane,Doe,jane@example.com\n', entityType: 'lead' }),
          item('Dry-Run Import', 'POST', '/imports/{{importId}}/dry-run'),
          item('Commit Import', 'POST', '/imports/{{importId}}/commit'),
          item('List Automation Rules', 'GET', '/automations'),
          item('Replay Dead-Letter Step', 'POST', '/automations/steps/{{stepId}}/replay'),
        ],
      },
      {
        name: 'Integrations & Search',
        item: [
          {
            name: 'External Lead Capture',
            request: {
              method: 'POST',
              header: [
                { key: 'Content-Type', value: 'application/json' },
                { key: 'X-API-Key', value: '{{captureKey}}' },
              ],
              url: { raw: '{{baseUrl}}/capture/leads', host: ['{{baseUrl}}'], path: ['capture', 'leads'] },
              body: {
                mode: 'raw',
                raw: JSON.stringify({
                  externalId: 'pm-001',
                  firstName: 'Nora',
                  lastName: 'Jensen',
                  email: 'nora.jensen@example.com',
                  consent: { granted: true, policyVersion: 'v2.1', consentedAt: '2026-12-01T10:00:00Z', channel: 'email' },
                }, null, 2),
              },
            },
          },
          item('Global Search (Ctrl+K)', 'GET', '/search?q=Northstar'),
          item('Sales Dashboard', 'GET', '/dashboard'),
        ],
      },
    ],
  };

  await fs.writeFile(
    path.join(REPO_ROOT, 'docs', 'postman_collection.json'),
    JSON.stringify(collection, null, 2),
    'utf8'
  );
  console.log('Generated docs/postman_collection.json');
}

main();
