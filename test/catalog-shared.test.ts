import { describe, expect, it } from 'vitest';
import { agentRefSlug, CATALOG_ERROR_CODES, parseAgentRef } from '../src/shared/catalog';

describe('catalog refs', () => {
  it('slugs refs for test ids', () => expect(agentRefSlug('project:p1:reviewer')).toBe('project-p1-reviewer'));
  it.each(['builtin:claude', 'unimux:a', 'user:b', 'project:p1:c'])('parses %s', (r) => expect(parseAgentRef(r)).not.toBeNull());
  it('gives the parts of a ref', () => {
    expect(parseAgentRef('user:b')).toEqual({ scope: 'user', name: 'b' });
    expect(parseAgentRef('project:a:b:c')).toEqual({ scope: 'project', projectId: 'a:b', name: 'c' });
  });
  it('rejects bad refs', () => { for (const r of ['', 'unimux:', 'x:a', 'project:p1', 'project::a', 'unimux:Bad', 'unimux:../a', 'user:a:b', `user:${'a'.repeat(65)}`]) expect(parseAgentRef(r)).toBeNull(); });
  it('error codes match Rust', () => expect(CATALOG_ERROR_CODES).toEqual(['conflict', 'invalid', 'exists', 'notFound', 'readOnly', 'busy', 'io', 'noBin']));
});
