import { describe, expect, it } from 'vitest';
import { choosePrinter, isAgentOnline, pickPrinter, printerRoles, roleTakes, sumatraPrintSettings, type PrinterSlot } from './agent';
import { agentPairSchema } from './schemas';

describe('sumatraPrintSettings', () => {
  const job = { copies: 2, pages: '1-3,5', sides: 'double' as const, colorMode: 'bw' as const, kind: 'pdf' as const };
  it('builds copies, pages, sides and colour', () => {
    expect(sumatraPrintSettings(job, { supportsDuplex: true })).toBe('2x,1-3,5,duplexlong,monochrome');
  });
  it('prints one side when the printer has no duplex', () => {
    expect(sumatraPrintSettings(job, { supportsDuplex: false })).toBe('2x,1-3,5,simplex,monochrome');
    expect(sumatraPrintSettings(job)).toBe('2x,1-3,5,simplex,monochrome');
  });
  it('omits the page list for all pages and fits photos', () => {
    expect(sumatraPrintSettings({ copies: 1, pages: null, sides: 'single', colorMode: 'color', kind: 'photo' })).toBe('1x,simplex,color,fit');
  });
  it('prints built layouts (passport sheet, two-up) at real size', () => {
    expect(sumatraPrintSettings({ copies: 2, pages: null, sides: 'single', colorMode: 'color', kind: 'pdf', layout: 'passport' })).toBe('2x,simplex,color,noscale');
    expect(sumatraPrintSettings({ copies: 1, pages: null, sides: 'single', colorMode: 'bw', kind: 'pdf', layout: 'fit' })).toBe('1x,simplex,monochrome');
  });
});

describe('choosePrinter', () => {
  const printers = [
    { name: 'HP LaserJet', isDefault: true },
    { name: 'Epson EcoTank', supportsColor: true },
  ];
  it('routes colour to the colour printer and B/W to the B/W printer', () => {
    const settings = { bwPrinter: 'HP LaserJet', colorPrinter: 'Epson EcoTank' };
    expect(choosePrinter('color', printers, settings)?.name).toBe('Epson EcoTank');
    expect(choosePrinter('bw', printers, settings)?.name).toBe('HP LaserJet');
  });
  it('falls back to the other chosen printer, then the default', () => {
    expect(choosePrinter('color', printers, { bwPrinter: 'HP LaserJet' })?.name).toBe('HP LaserJet');
    expect(choosePrinter('bw', printers, {})?.name).toBe('HP LaserJet');
    expect(choosePrinter('bw', printers, { bwPrinter: 'Gone printer' })?.name).toBe('HP LaserJet');
    expect(choosePrinter('bw', [], {})).toBeNull();
  });
});

describe('agent helpers', () => {
  it('is offline after 90 seconds', () => {
    const now = Date.parse('2026-12-12T10:00:00Z');
    expect(isAgentOnline(new Date(now - 60_000), now)).toBe(true);
    expect(isAgentOnline(new Date(now - 91_000), now)).toBe(false);
    expect(isAgentOnline(null, now)).toBe(false);
  });
  it('accepts only 6-digit codes', () => {
    expect(agentPairSchema.safeParse({ code: '012345', deviceName: 'Counter PC' }).success).toBe(true);
    expect(agentPairSchema.safeParse({ code: '12345', deviceName: 'Counter PC' }).success).toBe(false);
  });
});

describe('printerRoles', () => {
  const printers = [
    { name: 'HP LaserJet', isDefault: true, supportsColor: false },
    { name: 'Canon LBP', supportsColor: false },
    { name: 'Epson EcoTank', supportsColor: true },
  ];
  it("uses the agent's B/W and colour choice when the shop hasn't set roles", () => {
    expect(printerRoles(printers, { bwPrinter: 'HP LaserJet', colorPrinter: 'Epson EcoTank' })).toEqual({
      'HP LaserJet': 'bw',
      'Canon LBP': 'off',
      'Epson EcoTank': 'color',
    });
  });
  it("lets the shop's roles win, per printer", () => {
    const roles = printerRoles(printers, { bwPrinter: 'HP LaserJet', colorPrinter: 'Epson EcoTank' }, { 'Canon LBP': 'bw', 'Epson EcoTank': 'both', 'HP LaserJet': 'nonsense' });
    expect(roles).toEqual({ 'HP LaserJet': 'bw', 'Canon LBP': 'bw', 'Epson EcoTank': 'both' });
  });
  it('one printer for both when the agent and settings name the same one', () => {
    expect(printerRoles(printers, { bwPrinter: 'Epson EcoTank', colorPrinter: 'Epson EcoTank' })['Epson EcoTank']).toBe('both');
  });
  it('falls back to the Windows default printer when nothing is set', () => {
    expect(printerRoles(printers, {})).toEqual({ 'HP LaserJet': 'bw', 'Canon LBP': 'off', 'Epson EcoTank': 'off' });
    expect(printerRoles([{ name: 'Epson', supportsColor: true }], { bwPrinter: 'Uninstalled' })).toEqual({ Epson: 'both' });
    expect(printerRoles([], {})).toEqual({});
  });
  it('turning every printer off is respected (no fallback)', () => {
    expect(printerRoles(printers, {}, { 'HP LaserJet': 'off' })).toEqual({ 'HP LaserJet': 'off', 'Canon LBP': 'off', 'Epson EcoTank': 'off' });
  });
});

describe('pickPrinter', () => {
  const slot = (agentId: string, printer: string, role: PrinterSlot['role'], load: number): PrinterSlot => ({ agentId, printer, role, load });
  it('only colour printers take colour jobs; B/W jobs skip colour-only printers', () => {
    expect(roleTakes('color', 'bw')).toBe(false);
    expect(roleTakes('bw', 'color')).toBe(false);
    expect(roleTakes('both', 'color')).toBe(true);
    expect(roleTakes('off', 'bw')).toBe(false);
  });
  it('spreads jobs over printers of the same role by load', () => {
    const slots = [slot('pc1', 'HP', 'bw', 2), slot('pc2', 'Canon', 'bw', 1), slot('pc1', 'Epson', 'color', 0)];
    expect(pickPrinter('bw', slots)?.printer).toBe('Canon');
    expect(pickPrinter('color', slots)?.printer).toBe('Epson');
  });
  it('keeps the list order on ties, and returns null when nothing fits', () => {
    const slots = [slot('pc1', 'HP', 'bw', 0), slot('pc2', 'Canon', 'bw', 0)];
    expect(pickPrinter('bw', slots)?.printer).toBe('HP');
    expect(pickPrinter('color', slots)).toBeNull();
    expect(pickPrinter('bw', [slot('pc1', 'HP', 'off', 0)])).toBeNull();
  });
});

describe('paper sizes', () => {
  it('asks for the paper and enlarges an A4 PDF onto A3', () => {
    expect(sumatraPrintSettings({ copies: 1, pages: null, sides: 'single', colorMode: 'bw', kind: 'pdf', paperSize: 'A3' })).toBe('1x,simplex,monochrome,fit,paper=A3');
    expect(sumatraPrintSettings({ copies: 1, pages: null, sides: 'single', colorMode: 'bw', kind: 'pdf', paperSize: 'Legal', layout: 'id_card' })).toBe('1x,simplex,monochrome,noscale,paper=legal');
    expect(sumatraPrintSettings({ copies: 1, pages: null, sides: 'single', colorMode: 'bw', kind: 'pdf', paperSize: 'A4' })).toBe('1x,simplex,monochrome');
  });
  it('sends A3 only to printers that list it, or that report no sizes', () => {
    const a4only = { agentId: 'a', printer: 'Laser', role: 'both' as const, load: 0, paperSizes: ['A4', 'Legal'] };
    const a3 = { agentId: 'a', printer: 'Wide', role: 'both' as const, load: 5, paperSizes: ['A4', 'A3'] };
    expect(pickPrinter('bw', [a4only, a3], 'A3')?.printer).toBe('Wide');
    expect(pickPrinter('bw', [a4only, a3], 'A4')?.printer).toBe('Laser');
    expect(pickPrinter('bw', [a4only], 'A3')).toBeNull();
    expect(pickPrinter('bw', [{ ...a4only, paperSizes: undefined }], 'A3')?.printer).toBe('Laser');
  });
});
