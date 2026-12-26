import { describeSignOut } from '../sign-out';

describe('describeSignOut', () => {
  it('names the invite code, the only way back into the family on this device', () => {
    const message = describeSignOut('K7P2QX');
    expect(message).toContain('K7P2QX');
    expect(message).toContain('Join');
  });

  it('says nothing is deleted, so the parent does not fear losing the log', () => {
    expect(describeSignOut('K7P2QX')).toMatch(/nothing is deleted/i);
  });

  it('warns that the same name cannot be reused, because Join rejects it', () => {
    // join.tsx's "Name Already Taken" check matches the parent's own row.
    expect(describeSignOut('K7P2QX')).toMatch(/different name/i);
  });

  it('still warns when the code could not be read, without inventing one', () => {
    const message = describeSignOut(null);
    expect(message).toMatch(/invite code/i);
    expect(message).toMatch(/could not be loaded/i);
    expect(message).not.toMatch(/[A-HJ-NP-Z2-9]{6}/);
  });
});
