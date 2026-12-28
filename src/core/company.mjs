// Same visible brand, ignoring width, case and spacing. Don't guess aliases.
export const companyKey = name => (name || '').normalize('NFKC').toLowerCase().replace(/\s+/g, '');
