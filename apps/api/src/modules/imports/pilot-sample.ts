// The made-up pilot sample (M2-12): 300 customers with 500 sites and 2,000 machines, in the
// import's columns. No real names: every company, person and serial is invented and numbered,
// so the same call always gives the same files. The real pilot file replaces it when it arrives
// (P6).

const MODELS = ['PX-200', 'PX-300', 'RX-50', 'RX-80', 'VT-1000'] as const;
const CITIES = [
  ['Pune', 'Maharashtra', '411001'],
  ['Nashik', 'Maharashtra', '422001'],
  ['Indore', 'Madhya Pradesh', '452001'],
  ['Surat', 'Gujarat', '395003'],
  ['Hosur', 'Tamil Nadu', '635109'],
  ['Ludhiana', 'Punjab', '141001'],
] as const;
const TRADES = ['Packaging', 'Agro Foods', 'Plastics', 'Textiles', 'Auto Parts', 'Pharma'] as const;

const pad = (n: number, width: number) => String(n).padStart(width, '0');

export interface PilotSample {
  customers: string;
  machines: string;
  /** For the trial's timings: a serial and the models the catalogue needs. */
  someSerial: string;
  models: readonly string[];
}

export function pilotSample(distributor: string): PilotSample {
  const customerRows = [
    'external_system,external_id,legal_name,site_name,site_city,site_state,site_pin,contact_name,contact_phone',
  ];
  const sites: { customer: string; site: string }[] = [];
  for (let c = 1; c <= 300; c += 1) {
    const id = `PILOT-C${pad(c, 3)}`;
    const name = `Trial ${TRADES[c % TRADES.length]} ${pad(c, 3)} Pvt Ltd`;
    // 200 customers with two sites, 100 with one: 500 sites.
    const siteCount = c <= 200 ? 2 : 1;
    for (let s = 1; s <= siteCount; s += 1) {
      const [city, state, pin] = CITIES[(c + s) % CITIES.length] ?? CITIES[0];
      const site = `${city} Unit ${s}`;
      sites.push({ customer: id, site });
      customerRows.push(
        [
          'pilot',
          id,
          name,
          site,
          city,
          state,
          pin,
          `Contact ${pad(c, 3)}-${s}`,
          `+9198${pad(c * 10 + s, 8)}`,
        ].join(','),
      );
    }
  }
  const machineRows = [
    'external_system,external_id,model,serial_number,owner_customer,site_name,installation_date,distributor,operating_hours',
  ];
  let someSerial = '';
  for (let m = 1; m <= 2000; m += 1) {
    const place = sites[m % sites.length] ?? sites[0];
    if (!place) break;
    const serial = `PT${pad((m * 7919) % 1_000_000, 6)}`;
    if (m === 1234) someSerial = serial;
    const day = pad((m % 28) + 1, 2);
    const month = pad((m % 12) + 1, 2);
    machineRows.push(
      [
        'pilot',
        `PILOT-M${pad(m, 5)}`,
        MODELS[m % MODELS.length],
        serial,
        place.customer,
        place.site,
        `${day}-${month}-202${m % 5}`,
        m % 4 === 0 ? distributor : '',
        String((m * 37) % 9000),
      ].join(','),
    );
  }
  return {
    customers: `${customerRows.join('\n')}\n`,
    machines: `${machineRows.join('\n')}\n`,
    someSerial,
    models: MODELS,
  };
}
