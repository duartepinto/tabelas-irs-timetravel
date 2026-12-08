// Run with:  node --test          (from the repo root; needs Node 18+)
//
// No dependencies, no build step. The tests load the real script.js into a VM
// with a minimal DOM shim, so they exercise the shipping code path rather than
// a reimplementation of it.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));

// --- harness ---------------------------------------------------------------

function makeElement(id) {
    return {
        id, value: '', textContent: '', innerHTML: '', className: '', title: '',
        style: {}, children: [], listeners: {}, dataset: {}, attributes: {},
        appendChild(child) { this.children.push(child); registerFrom(child); },
        addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
        setAttribute(name, value) { this.attributes[name] = value; },
        getAttribute(name) { return this.attributes[name]; },
        querySelector() { return makeElement('stub'); },
        querySelectorAll() { return []; },
        getContext() { return {}; },
        classList: { add() {}, remove() {}, contains() { return false; } }
    };
}

// `browser` stands in for the visitor: { languages, timeZone }. Left out, there
// is no navigator at all, which the page treats as "can't tell" -> Portuguese.
function boot(browser) {
    const elements = {};
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    for (const match of html.match(/id="([^"]+)"/g) || []) {
        const id = match.slice(4, -1);
        elements[id] = makeElement(id);
    }

    // Elements that script.js creates at runtime (profile inputs) only exist
    // once appended, so pick their ids out of the injected markup.
    function registerFrom(el) {
        for (const match of (el.innerHTML || '').match(/id="([^"]+)"/g) || []) {
            const id = match.slice(4, -1);
            elements[id] ||= makeElement(id);
        }
        el.children.forEach(registerFrom);
    }
    globalThis.registerFrom = registerFrom;

    const charts = [];
    let onReady = null;

    const sandbox = {
        console, setTimeout, clearTimeout, Date, Math, JSON, parseFloat, parseInt, isFinite,
        document: {
            getElementById: (id) => elements[id] || null,
            createElement: () => makeElement(''),
            querySelector: () => makeElement('stub'),
            querySelectorAll: () => [],
            addEventListener(type, fn) { if (type === 'DOMContentLoaded') onReady = fn; }
        },
        Chart: class { constructor(ctx, config) { charts.push(config); } destroy() {} },
        fetch: async (file) => ({
            json: async () => JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'))
        })
    };
    if (browser) {
        sandbox.navigator = { languages: browser.languages, language: browser.languages[0] };
        sandbox.Intl = { DateTimeFormat: () => ({ resolvedOptions: () => ({ timeZone: browser.timeZone }) }) };
    }
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    sandbox.registerFrom = registerFrom;
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'i18n.js'), 'utf8'), sandbox);
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8'), sandbox);

    // Construct exactly one instance, as the page does. Firing the
    // DOMContentLoaded hook as well would build a second one writing into the
    // same elements, doubling anything that appends (the sources list did).
    assert.ok(onReady, 'script.js should register a DOMContentLoaded handler');
    const calc = vm.runInContext('globalThis.__calc = new TaxCalculator(); __calc', sandbox);
    const i18n = vm.runInContext('I18n', sandbox);
    return { calc, charts, elements, i18n };
}

// Wait for the async init() chain (fetches resolve on the microtask queue).
async function ready(browser) {
    const h = boot(browser);
    for (let i = 0; i < 50 && !h.calc.deductionsData.length; i++) {
        await new Promise((r) => setTimeout(r, 10));
    }
    await new Promise((r) => setTimeout(r, 50));
    return h;
}

const deductions = read('deductions.json');
const profiles = read('profiles.json');
const byYear = Object.fromEntries(deductions.map((d) => [d.year, d]));

// --- the statute, transcribed independently of how the JSON was generated ---
// [year, category, percentage, cap]  cap === null means "the deduction did not
// exist that year"; Infinity means "existed, with no ceiling".
const STATUTE = [
    // art. 82.o - saude: 30% uncapped until 2011, then 10% capped at 2 x IAS
    [2005, 'health', 0.30, Infinity],
    [2008, 'health', 0.30, Infinity],
    [2011, 'health', 0.30, Infinity],
    [2012, 'health', 0.10, 838.44],
    [2014, 'health', 0.10, 838.44],
    [2015, 'health', 0.15, 1000],
    [2025, 'health', 0.15, 1000],

    // art. 83.o - educacao: 30%, cap 160% of RMMG (frozen at 475 EUR from 2011)
    [2005, 'education', 0.30, 599.52],
    [2006, 'education', 0.30, 617.44],
    [2007, 'education', 0.30, 644.80],
    [2008, 'education', 0.30, 681.60],
    [2009, 'education', 0.30, 720.00],
    [2010, 'education', 0.30, 760.00],
    [2014, 'education', 0.30, 760.00],
    [2015, 'education', 0.30, 800],

    // art. 84.o - lares: 25%; fixed amount to 2006, then 85% of RMMG
    [2005, 'nursingHome', 0.25, 316],
    [2006, 'nursingHome', 0.25, 323],
    [2007, 'nursingHome', 0.25, 342.55],
    [2008, 'nursingHome', 0.25, 362.10],
    [2009, 'nursingHome', 0.25, 382.50],
    [2010, 'nursingHome', 0.25, 403.75],
    [2025, 'nursingHome', 0.25, 403.75],

    // art. 85.o / 78.o-E - imoveis
    [2005, 'rent', 0.30, 549], [2005, 'mortgageInterest', 0.30, 549],
    [2006, 'rent', 0.30, 562], [2007, 'rent', 0.30, 574],
    [2008, 'rent', 0.30, 586], [2009, 'rent', 0.30, 586],
    [2010, 'rent', 0.30, 591], [2011, 'rent', 0.30, 591],
    [2012, 'rent', 0.15, 591],
    [2013, 'rent', 0.15, 502],
    [2024, 'rent', 0.15, 600],
    [2025, 'rent', 0.15, 700],

    // Deliberate departure from the law. Lei 64-B/2011 closed the interest
    // deduction to new contracts from 2012; art. 78.o-E n.o 1 b) still grants
    // 296 EUR to anyone holding a pre-2012 contract, and always has. The series
    // is cut at 2011 anyway, because nobody has been able to enter it since and
    // carrying it forward would suggest a deduction that is still open.
    [2012, 'mortgageInterest', 0.15, null],
    [2013, 'mortgageInterest', 0.15, null],
    [2025, 'mortgageInterest', 0.15, null],

    // EBF art. 21.o - PPR: revoked for 2005, then 20% capped at 400 EUR/taxpayer
    [2005, 'retirementSavings', 0.20, null],
    [2006, 'retirementSavings', 0.20, 400],
    [2025, 'retirementSavings', 0.20, 400],

    // art. 78.o-F - IVA em fatura. One shared 250 EUR ceiling per household.
    // n.o 1 sectors deduct 15%; n.o 3 (transport passes) and n.o 7 (press
    // subscriptions) deduct 100%; n.o 6 (veterinary medicines) deducts 35% since
    // 2022, after 15% in 2020 and 22.5% in 2021, and was not covered before.
    [2013, 'vatRestaurants', 0.15, 250],
    [2025, 'vatRestaurants', 0.15, 250],
    [2013, 'vatMechanic', 0.15, 250],
    [2013, 'vatHairdressers', 0.15, 250],
    [2015, 'vatVet', 0.35, null],
    [2016, 'vatVet', 0, 250],
    [2020, 'vatVet', 0.15, 250],
    [2021, 'vatVet', 0.225, 250],
    [2022, 'vatVet', 0.35, 250],
    [2015, 'vatPublicTransport', 1.0, null],
    [2016, 'vatPublicTransport', 1.0, 250],
    // Gyms: 15% under n.o 1 f) from 2021; Lei 82/2023 revoked that alinea and in
    // the same law added n.o 8 with the same CAE at 30%, so 2024 is a doubling,
    // not a removal.
    [2020, 'vatFitness', 0.15, null],
    [2021, 'vatFitness', 0.15, 250],
    [2023, 'vatFitness', 0.15, 250],
    [2024, 'vatFitness', 0.30, 250],
    [2025, 'vatFitness', 0.30, 250],

    // art. 78.o-H - trabalho domestico, added by Lei 82/2023, from 2024
    [2023, 'domesticWork', 0.05, null],
    [2024, 'domesticWork', 0.05, 200],
    [2025, 'domesticWork', 0.05, 200],
    [2022, 'vatPress', 1.0, null],
    [2023, 'vatPress', 1.0, 250],

    // art. 78.o-B - despesas gerais familiares: only from 2015, 250 EUR/taxpayer
    [2005, 'familyExpenses', 0.35, null],
    [2012, 'familyExpenses', 0.35, null],
    [2014, 'familyExpenses', 0.35, null],
    [2015, 'familyExpenses', 0.35, 250],
    [2025, 'familyExpenses', 0.35, 250]
];

// --- tests -----------------------------------------------------------------

test('deductions.json runs from 2005 to the latest year with no gaps', () => {
    const years = deductions.map((d) => d.year).sort((a, b) => a - b);
    assert.equal(years[0], 2005);
    // The end moves as new years are added, so assert contiguity, not a literal.
    for (let y = years[0]; y <= years.at(-1); y++) {
        assert.ok(years.includes(y), `missing year ${y}`);
    }
    assert.ok(years.at(-1) >= 2025, `series ends at ${years.at(-1)}`);
});

test('deductions.json is internally well-formed', () => {
    for (const entry of deductions) {
        for (const [key, rule] of Object.entries(entry.deductions)) {
            const where = `${entry.label}/${key}`;
            // Zero is legitimate only for vatVet 2016-2019: the sector existed,
            // but the veterinary medicines the profile models were not yet covered.
            const zeroOk = key === 'vatVet' && entry.year >= 2016 && entry.year <= 2019;
            assert.ok((rule.percentage > 0 || (zeroOk && rule.percentage === 0)) && rule.percentage <= 1,
                `${where}: bad percentage`);
            assert.ok(rule.limit === null || rule.limit > 0, `${where}: bad limit`);
            if (rule.unlimited) {
                assert.equal(rule.limit, null, `${where}: unlimited must pair with limit null`);
            }
            assert.ok(rule.name && rule.description, `${where}: missing name/description`);
        }
        assert.ok(entry.source.url, `${entry.label}: missing source url`);
    }
});

test('rules match the statute', async () => {
    const { calc } = await ready();
    for (const [year, category, percentage, cap] of STATUTE) {
        const rule = calc.deductionRule(byYear[year], category);
        const where = `${year}/${category}`;
        if (cap === null) {
            assert.equal(rule, null, `${where}: expected no deduction, got ${JSON.stringify(rule)}`);
            continue;
        }
        assert.ok(rule, `${where}: expected a deduction, got none`);
        assert.equal(rule.percentage, percentage, `${where}: percentage`);
        assert.equal(rule.cap, cap, `${where}: cap`);
    }
});

// Every category, every year, transcribed from the legislation rather than read
// back from the data. [from, to, percentage, cap]; cap null means the deduction
// did not exist in that span, Infinity means it existed with no ceiling.
const REGIMES = {
    // art. 25.o - deducao especifica: 72% x 12 x RMMG, then fixed, then 8,54 x IAS
    base: [
        [2005, 2005, 1, 3237.41], [2006, 2006, 1, 3334.18], [2007, 2007, 1, 3481.92],
        [2008, 2008, 1, 3680.64], [2009, 2009, 1, 3888], [2010, 2023, 1, 4104],
        [2024, 2024, 1, 4350.24], [2025, 2025, 1, 4462.15], [2026, 2026, 1, 4587.09],
        // 2027: IAS 555.39 EUR as computed by the formula; the portaria is pending
        [2027, 2027, 1, 4743.03]
    ],
    // art. 79.o n.o 1 a): per taxpayer, abolished in 2015. 2005-2006 values are
    // per spouse (50% of RMMG); a single taxpayer got 60%, held in limitSingle.
    personal: [
        [2005, 2005, 1, 187.35], [2006, 2006, 1, 192.95], [2007, 2007, 1, 221.65],
        [2008, 2008, 1, 234.30], [2009, 2009, 1, 247.50], [2010, 2012, 1, 261.25],
        [2013, 2014, 1, 213.75], [2015, 2027, 1, null]
    ],
    // art. 79.o n.o 1 d) then 78.o-A: per dependent. 40% of RMMG to 2010, 40% of
    // the frozen 475 EUR base to 2012, 45% of it to 2014, then fixed amounts.
    dependents: [
        [2005, 2005, 1, 149.88], [2006, 2006, 1, 154.36], [2007, 2007, 1, 161.20],
        [2008, 2008, 1, 170.40], [2009, 2009, 1, 180], [2010, 2012, 1, 190],
        [2013, 2014, 1, 213.75], [2015, 2015, 1, 325], [2016, 2027, 1, 600]
    ],
    // art. 82.o then 78.o-C
    health: [[2005, 2011, 0.30, Infinity], [2012, 2014, 0.10, 838.44], [2015, 2027, 0.15, 1000]],
    // art. 83.o then 78.o-D: 160% of RMMG, frozen at RMMG(2010) from 2011
    education: [
        [2005, 2005, 0.30, 599.52], [2006, 2006, 0.30, 617.44], [2007, 2007, 0.30, 644.80],
        [2008, 2008, 0.30, 681.60], [2009, 2009, 0.30, 720], [2010, 2014, 0.30, 760],
        [2015, 2027, 0.30, 800]
    ],
    // art. 84.o: fixed to 2006, then 85% of RMMG, frozen from 2010
    nursingHome: [
        [2005, 2005, 0.25, 316], [2006, 2006, 0.25, 323], [2007, 2007, 0.25, 342.55],
        [2008, 2008, 0.25, 362.10], [2009, 2009, 0.25, 382.50], [2010, 2027, 0.25, 403.75]
    ],
    // art. 85.o then 78.o-E
    rent: [
        [2005, 2005, 0.30, 549], [2006, 2006, 0.30, 562], [2007, 2007, 0.30, 574],
        [2008, 2009, 0.30, 586], [2010, 2011, 0.30, 591], [2012, 2012, 0.15, 591],
        [2013, 2023, 0.15, 502], [2024, 2024, 0.15, 600], [2025, 2025, 0.15, 700],
        [2026, 2026, 0.15, 900], [2027, 2027, 0.15, 1000]
    ],
    // closed to new contracts from 2012; the series is cut there on purpose
    mortgageInterest: [
        [2005, 2005, 0.30, 549], [2006, 2006, 0.30, 562], [2007, 2007, 0.30, 574],
        [2008, 2009, 0.30, 586], [2010, 2011, 0.30, 591], [2012, 2027, 0.15, null]
    ],
    // EBF art. 21.o: revoked for 2005, restored at 400/350/300 from 2006
    retirementSavings: [[2005, 2005, 0.20, null], [2006, 2027, 0.20, 400]],
    // art. 78.o-B
    familyExpenses: [[2005, 2014, 0.35, null], [2015, 2027, 0.35, 250]],
    // art. 78.o-H
    domesticWork: [[2005, 2023, 0.05, null], [2024, 2027, 0.05, 200]],
    // art. 78.o-F, all sharing one 250 EUR household ceiling
    vatRestaurants: [[2005, 2012, 0.15, null], [2013, 2027, 0.15, 250]],
    vatMechanic: [[2005, 2012, 0.15, null], [2013, 2027, 0.15, 250]],
    vatHairdressers: [[2005, 2012, 0.15, null], [2013, 2027, 0.15, 250]],
    // n.o 1 e) (services, 15%) from 2016; the medicines modelled here only from
    // 2020 (Lei 2/2020, 15%), then 22.5% (Lei 75-B/2020), 35% (Lei 12/2022) and
    // 36% (OE2027)
    vatVet: [
        [2005, 2015, 0, null], [2016, 2019, 0, 250], [2020, 2020, 0.15, 250],
        [2021, 2021, 0.225, 250], [2022, 2026, 0.35, 250], [2027, 2027, 0.36, 250]
    ],
    vatPublicTransport: [[2005, 2015, 1, null], [2016, 2027, 1, 250]],
    vatFitness: [[2005, 2020, 0.15, null], [2021, 2023, 0.15, 250], [2024, 2027, 0.30, 250]],
    vatPress: [[2005, 2022, 1, null], [2023, 2027, 1, 250]],
    vatCulture: [[2005, 2025, 0.15, null], [2026, 2027, 0.15, 250]]
};

test('every category matches the statute in every single year', async () => {
    const { calc } = await ready();
    let checked = 0;

    for (const [category, spans] of Object.entries(REGIMES)) {
        for (const [from, to, percentage, cap] of spans) {
            for (let year = from; year <= to; year++) {
                if (!byYear[year]) continue;
                const rule = calc.deductionRule(byYear[year], category);
                const where = `${year}/${category}`;

                if (cap === null) {
                    assert.equal(rule, null, `${where}: should not exist`);
                } else {
                    assert.ok(rule, `${where}: should exist`);
                    assert.equal(rule.percentage, percentage, `${where}: percentage`);
                    assert.equal(rule.cap, cap, `${where}: cap`);
                }
                checked++;
            }
        }
    }
    // Nothing in the data may escape the table above.
    for (const entry of deductions) {
        for (const category of Object.keys(entry.deductions)) {
            assert.ok(REGIMES[category], `${entry.label}: ${category} is not covered by REGIMES`);
        }
    }
    assert.ok(checked > 300, `expected full coverage, only checked ${checked}`);
});

test('despesas gerais familiares exist only from 2015', () => {
    for (const entry of deductions) {
        const rule = entry.deductions.familyExpenses;
        assert.ok(rule, `${entry.label}: key should be present for documentation`);
        if (entry.year < 2015) {
            assert.equal(rule.limit, null, `${entry.label}: should not exist before 2015`);
        } else {
            assert.equal(rule.limit, 250, `${entry.label}: 250 EUR per sujeito passivo`);
        }
    }
});

test('deduction is rate x spend, capped', async () => {
    const { calc } = await ready();
    // baseYear === the year under test, so inflation is the identity here and
    // the arithmetic is exactly what the statute says.
    const at = (y, cat, spend, taxpayers = 1) =>
        calc.deductionFor(byYear[y], cat, spend, taxpayers);

    assert.equal(at(2008, 'health', 1000), 300);            // 30%, no ceiling
    assert.equal(at(2008, 'health', 100000), 30000);        // still no ceiling
    assert.equal(at(2012, 'health', 1000), 100);            // 10%, under cap
    assert.equal(at(2012, 'health', 100000), 838.44);       // 10%, capped
    assert.equal(at(2025, 'health', 1000), 150);            // 15%, under cap
    assert.equal(at(2025, 'health', 100000), 1000);         // 15%, capped
    assert.equal(at(2013, 'rent', 10000), 502);             // capped
    assert.equal(at(2025, 'rent', 1000), 150);              // under cap
    assert.equal(at(2006, 'retirementSavings', 1000), 200); // 20%, under cap
    assert.equal(at(2006, 'retirementSavings', 5000), 400); // capped
});

test('per-taxpayer caps scale with the number of taxpayers', async () => {
    const { calc } = await ready();
    const at = (y, cat, spend, tp) => calc.deductionFor(byYear[y], cat, spend, tp);

    // art. 78.o-B: 250 EUR "para cada sujeito passivo"
    assert.equal(at(2025, 'familyExpenses', 100000, 1), 250);
    assert.equal(at(2025, 'familyExpenses', 100000, 2), 500);
    // EBF art. 21.o: 400 EUR "por sujeito passivo"
    assert.equal(at(2025, 'retirementSavings', 100000, 1), 400);
    assert.equal(at(2025, 'retirementSavings', 100000, 2), 800);
    // Household caps must NOT scale.
    assert.equal(at(2025, 'health', 100000, 2), 1000);
    assert.equal(at(2025, 'education', 100000, 2), 800);
});

test('categories that did not exist yield zero, not a stray value', async () => {
    const { calc } = await ready();
    for (const y of [2005, 2010, 2014]) {
        assert.equal(calc.deductionFor(byYear[y], 'familyExpenses', 99999, 2), 0, `${y}`);
    }
    assert.equal(calc.deductionFor(byYear[2005], 'retirementSavings', 99999, 1), 0);
});

test('juros and rendas are not cumulative while they share a cap', async () => {
    const { calc } = await ready();
    const spend = { mortgageInterest: 5000, rent: 5000 };

    // 2010: one shared 591 EUR ceiling, art. 85.o n.o 3 -> count the larger only.
    assert.equal(calc.housingDeduction(byYear[2010], spend, 1), 591);
    assert.equal(calc.housingDeduction(byYear[2011], spend, 1), 591);

    // From 2012 the dataset carries rendas only, so housing is just that, and
    // interest entered by the user is ignored rather than added.
    assert.equal(calc.housingDeduction(byYear[2012], spend, 1), 591);
    assert.equal(calc.housingDeduction(byYear[2013], spend, 1), 502);
    assert.equal(calc.housingDeduction(byYear[2025], spend, 1), 700);
});

test('the interest deduction series stops at 2011 on purpose', () => {
    for (const entry of deductions) {
        const present = Boolean(entry.deductions.mortgageInterest);
        assert.equal(
            present, entry.year <= 2011,
            `${entry.label}: mortgageInterest should be ${entry.year <= 2011 ? 'present' : 'absent'}`
        );
    }
    // Rendas is unaffected and runs the whole way.
    for (const entry of deductions) {
        assert.ok(entry.deductions.rent, `${entry.label}: rent should be present`);
    }
});

test('inflation series means "prices rose during year Y" (Y -> Y+1)', async () => {
    const { calc } = await ready();
    const inflation = read('inflation_pt.json');
    const rate = (y) => {
        const v = inflation[String(y)];
        return typeof v === 'object' ? v.value : v;
    };

    // Forward one year applies the SOURCE year's rate (inflation during it).
    assert.equal(
        calc.adjustForInflation(100, 2023, 2024),
        100 * (1 + rate(2023) / 100)
    );
    // Backward one year undoes the TARGET year's rate.
    assert.equal(
        calc.adjustForInflation(100, 2023, 2022),
        100 / (1 + rate(2022) / 100)
    );
    // Two years forward compounds the source year and the one after it.
    assert.ok(Math.abs(
        calc.adjustForInflation(100, 2022, 2024) -
        100 * (1 + rate(2022) / 100) * (1 + rate(2023) / 100)
    ) < 1e-9);
});

test('inflation data covers every year the app converts between', () => {
    const inflation = read('inflation_pt.json');
    const latest = Math.max(...deductions.map((d) => d.year));
    // Converting a value into year N euros needs the rate of every year before
    // N (year Y's rate moves Y -> Y+1). A missing year is silently treated as 0%
    // and understates the result.
    for (let y = 2005; y < latest; y++) {
        assert.ok(
            Object.prototype.hasOwnProperty.call(inflation, String(y)),
            `inflation_pt.json is missing ${y}; values in ${y + 1} euros are understated`
        );
    }
});

test('inflation adjustment round-trips', async () => {
    const { calc } = await ready();
    for (const year of [2005, 2012, 2020, 2024]) {
        const there = calc.adjustForInflation(1000, 2023, year);
        const back = calc.adjustForInflation(there, year, 2023);
        assert.ok(Math.abs(back - 1000) < 1e-9, `${year}: ${back}`);
    }
});

test('every profile simulates cleanly across every year', async () => {
    const { calc } = await ready();
    const baseYear = profiles.meta.baseYear;

    for (const profile of profiles.profiles) {
        const taxpayers = profile.household.taxpayers;
        const spending = Object.fromEntries(
            profiles.categories.map((c) => [c, profile.spending[c].value])
        );

        for (const entry of deductions) {
            let total = 0;
            for (const category of profiles.categories) {
                if (category === 'mortgageInterest' || category === 'rent') continue;
                if (category.startsWith('vat')) continue; // summed as one capped group
                const got = calc.deductionFor(entry, category, spending[category], taxpayers);
                const where = `${profile.id}/${entry.label}/${category}`;

                assert.ok(Number.isFinite(got), `${where}: not finite (${got})`);
                assert.ok(got >= 0, `${where}: negative (${got})`);

                const rule = calc.deductionRule(entry, category);
                if (rule && Number.isFinite(rule.cap)) {
                    const cap = ['familyExpenses', 'retirementSavings'].includes(category)
                        ? rule.cap * taxpayers
                        : rule.cap;
                    assert.ok(got <= cap + 1e-9, `${where}: ${got} exceeds cap ${cap}`);
                }
                total += got;
            }
            const housing = calc.housingDeduction(entry, spending, taxpayers);
            assert.ok(Number.isFinite(housing) && housing >= 0, `${profile.id}/${entry.label}: housing`);
            total += housing;

            const vat = calc.vatDeduction(entry, spending);
            assert.ok(Number.isFinite(vat) && vat >= 0, `${profile.id}/${entry.label}: vat`);
            total += vat;
            assert.ok(Number.isFinite(total) && total >= 0, `${profile.id}/${entry.label}: total`);
        }
    }
});

test('a constant nominal spend gives a constant nominal deduction', async () => {
    const { calc } = await ready();
    const window = deductions
        .filter((d) => d.year >= 2005 && d.year <= 2011)
        .sort((a, b) => a.year - b.year);

    // Education was 30% throughout 2005-2011 and 1284 EUR of spending never
    // reaches the ceiling, so the nominal deduction is the same every year...
    const nominal = window.map((yearData) =>
        calc.deductionFor(yearData, 'education', 1284, 2)
    );
    for (const value of nominal) {
        assert.ok(Math.abs(value - nominal[0]) < 1e-9, `expected a flat nominal series: ${nominal}`);
    }

    // ...and its value in reference-year euros therefore FALLS every year, purely
    // because the same euros buy less later. That is the known cost of holding
    // the spend nominal rather than real: it shows erosion even where the rule
    // never changed.
    const real = window.map((yearData, i) =>
        calc.adjustForInflation(nominal[i], yearData.year, calc.referenceYear())
    );
    for (let i = 1; i < real.length; i++) {
        assert.ok(real[i] < real[i - 1], `real value should fall: ${real}`);
    }

    // A frozen cap erodes on top of that. 6000 EUR of PPR is above the 800 EUR
    // couple ceiling in every year, so the deduction is pinned to the cap and
    // only inflation moves it.
    const capped = window.map((yearData) =>
        calc.deductionFor(yearData, 'retirementSavings', 6000, 2)
    );
    for (const value of capped.slice(1)) {
        assert.equal(value, 800, 'should sit exactly on the 400 EUR/taxpayer cap');
    }
});

test('no category deflates its spend, not just PPR', async () => {
    const { calc } = await ready();
    const SPEND = 3000;
    const byAscending = deductions.slice().sort((a, b) => a.year - b.year);

    // Wherever two consecutive years carry an identical rule, the same spend must
    // produce an identical NOMINAL deduction. Any surviving inflation adjustment
    // on the spend side would make them differ.
    let compared = 0;
    for (let i = 1; i < byAscending.length; i++) {
        const prev = byAscending[i - 1];
        const curr = byAscending[i];
        for (const category of Object.keys(curr.deductions)) {
            const a = prev.deductions[category];
            const b = curr.deductions[category];
            if (!a || !b) continue;
            if (a.limit !== b.limit || a.percentage !== b.percentage) continue;
            if (a.limit === null) continue;

            const before = calc.deductionFor(prev, category, SPEND, 2);
            const after = calc.deductionFor(curr, category, SPEND, 2);
            assert.ok(
                Math.abs(before - after) < 1e-9,
                `${category}: ${prev.label} gave ${before} but ${curr.label} gave ${after} ` +
                'for the same spend under an identical rule'
            );
            compared++;
        }
    }
    assert.ok(compared > 100, `expected many comparisons, made ${compared}`);

    // Same for the grouped paths.
    const housing = { mortgageInterest: SPEND, rent: 0 };
    assert.equal(
        calc.housingDeduction(byYear[2016], housing, 2),
        calc.housingDeduction(byYear[2017], housing, 2)
    );
    const vat = Object.fromEntries(
        profiles.categories.filter((c) => c.startsWith('vat')).map((c) => [c, 100])
    );
    assert.equal(calc.vatDeduction(byYear[2018], vat), calc.vatDeduction(byYear[2019], vat));

    // And the art. 25.o allowance. The 2016 and 2017 brackets differ in shape but
    // give the same relief at this income, so compare with a tolerance rather
    // than exactly: the two sums land ~1e-12 apart in floating point.
    assert.ok(
        Math.abs(
            calc.specificDeductionValue(byYear[2016], 30000) -
            calc.specificDeductionValue(byYear[2017], 30000)
        ) < 1e-6
    );
});

test('the art. 25.o allowance uses the income deflated from the base year', async () => {
    const { calc, charts, elements } = await ready();

    // 20 000 EUR sits near a bracket edge in the older years, so deflating it
    // changes the marginal rate and therefore the allowance's value.
    elements.income.value = '20000';
    elements.baseYear.value = '2025';
    calc.calculateProfileChart();
    const series = charts[charts.length - 1].data.datasets
        .find((d) => d.label.startsWith('Dedução específica'));
    assert.ok(series, 'no Dedução específica series');

    const ref = calc.referenceYear();
    for (const year of [2005, 2015, 2025]) {
        const i = deductions.findIndex((e) => e.year === year);
        const deflated = calc.adjustForInflation(20000, 2025, year);
        const expected = calc.adjustForInflation(
            calc.specificDeductionValue(byYear[year], deflated), year, ref);
        assert.ok(Math.abs(series.data[i] - expected) < 1e-9, `${year}: ${series.data[i]} vs ${expected}`);
    }

    const i2005 = deductions.findIndex((e) => e.year === 2005);
    const undeflated = calc.adjustForInflation(calc.specificDeductionValue(byYear[2005], 20000), 2005, ref);
    assert.ok(series.data[i2005] < undeflated - 100, '2005 still looks computed on the undeflated income');
});

test('the per-child deduction scales with dependents and reaches the profile chart', async () => {
    const { calc, charts } = await ready();

    assert.equal(calc.dependentsDeduction(byYear[2026], 2), 1200);
    assert.equal(calc.dependentsDeduction(byYear[2013], 3), 3 * 213.75);
    assert.equal(calc.dependentsDeduction(byYear[2026], 0), 0);

    // It is not a spending category, so it must not appear as an input.
    assert.ok(!profiles.categories.includes('dependents'));

    const withKids = profiles.profiles.find((p) => p.household.dependents > 0);
    const withoutKids = profiles.profiles.find((p) => !p.household.dependents);
    assert.ok(withKids && withoutKids, 'need one profile of each kind');

    const seriesFor = (profile) => {
        calc.currentTaxpayers = profile.household.taxpayers;
        calc.currentDependents = profile.household.dependents || 0;
        calc.currentSpending = Object.fromEntries(
            profiles.categories.map((c) => [c, profile.spending[c].value]));
        calc.calculateProfileChart();
        const chart = charts[charts.length - 1];
        return chart.data.datasets.find((d) => d.label.startsWith('Dependentes'));
    };

    const series = seriesFor(withKids);
    assert.ok(series, 'profile with children has no Dependentes series');
    const i = deductions.findIndex((e) => e.year === 2026);
    const expected = calc.adjustForInflation(600 * withKids.household.dependents, 2026, calc.referenceYear());
    assert.ok(Math.abs(series.data[i] - expected) < 1e-9, `2026: ${series.data[i]} vs ${expected}`);

    assert.equal(seriesFor(withoutKids), undefined, 'childless profile should have no Dependentes series');
});

test('the pre-2015 personal deduction counts every taxpayer and ends in 2014', async () => {
    const { calc, charts } = await ready();

    assert.equal(calc.personalDeduction(byYear[2014], 2), 2 * 213.75);
    assert.equal(calc.personalDeduction(byYear[2010], 1), 261.25);
    // 2005-2006: a single taxpayer got 60% of RMMG, each spouse 50%.
    assert.equal(calc.personalDeduction(byYear[2005], 1), 224.82);
    assert.equal(calc.personalDeduction(byYear[2005], 2), 2 * 187.35);
    assert.equal(calc.personalDeduction(byYear[2015], 2), 0);
    assert.equal(calc.personalDeduction(byYear[2026], 1), 0);

    const couple = profiles.profiles.find((p) => p.household.taxpayers === 2);
    calc.currentTaxpayers = 2;
    calc.currentDependents = couple.household.dependents || 0;
    calc.currentSpending = Object.fromEntries(
        profiles.categories.map((c) => [c, couple.spending[c].value]));
    calc.calculateProfileChart();
    const series = charts[charts.length - 1].data.datasets
        .find((d) => d.label === 'Dedução pessoal');
    assert.ok(series, 'profile chart has no Dedução pessoal series');
    const at = (year) => deductions.findIndex((e) => e.year === year);
    assert.equal(series.data[at(2015)], 0);
    const expected = calc.adjustForInflation(2 * 213.75, 2014, calc.referenceYear());
    assert.ok(Math.abs(series.data[at(2014)] - expected) < 1e-9);
});

test('invoice-VAT deductions share one global ceiling', async () => {
    const { calc } = await ready();
    const BASE = 2023;
    const sectors = profiles.categories.filter((c) => c.startsWith('vat'));

    // Enough spending in every sector to blow well past 250 EUR individually.
    const huge = Object.fromEntries(sectors.map((c) => [c, 200000]));
    for (const year of [2013, 2016, 2021, 2023, 2025]) {
        const got = calc.vatDeduction(byYear[year], huge);
        assert.equal(got, 250, `${year}: should be capped once at 250, not per sector`);
    }

    // The deduction applies to the VAT inside the price, not to the price.
    // 2025 mechanic: 23% VAT, 15% of it deductible.
    const mechanicOnly = Object.fromEntries(sectors.map((c) => [c, 0]));
    mechanicOnly.vatMechanic = 1230;
    const expected = 0.15 * (1230 * 0.23 / 1.23); // 1230 gross -> 230 VAT -> 34.50
    const got = calc.vatDeduction(byYear[2025], mechanicOnly);
    assert.ok(Math.abs(got - expected) < 0.01, `expected ~${expected}, got ${got}`);

    // Nothing before 2013: the regime did not exist.
    for (const year of [2005, 2010, 2012]) {
        assert.equal(calc.vatDeduction(byYear[year], huge), 0, `${year}`);
    }
});

test('VAT sectors appear and disappear on the right years', async () => {
    const { calc } = await ready();
    const present = (year, category) => calc.deductionRule(byYear[year], category) !== null;

    // Vet and public transport were added by Lei 7-A/2016, so not in 2015.
    assert.equal(present(2015, 'vatVet'), false);
    assert.equal(present(2016, 'vatVet'), true);
    assert.equal(present(2015, 'vatPublicTransport'), false);
    assert.equal(present(2016, 'vatPublicTransport'), true);

    // Gyms: added by Lei 75-B/2020. Lei 82/2023 moved them from n.o 1 f) to
    // n.o 8 and doubled the rate, so they continue past 2023.
    assert.equal(present(2020, 'vatFitness'), false);
    assert.equal(present(2021, 'vatFitness'), true);
    assert.equal(present(2023, 'vatFitness'), true);
    assert.equal(present(2024, 'vatFitness'), true);
    assert.equal(calc.deductionRule(byYear[2023], 'vatFitness').percentage, 0.15);
    assert.equal(calc.deductionRule(byYear[2024], 'vatFitness').percentage, 0.30);

    // Press subscriptions: added by Lei 24-D/2022.
    assert.equal(present(2022, 'vatPress'), false);
    assert.equal(present(2023, 'vatPress'), true);

    // The three founding sectors run from 2013.
    for (const category of ['vatRestaurants', 'vatMechanic', 'vatHairdressers']) {
        assert.equal(present(2012, category), false, `${category} in 2012`);
        assert.equal(present(2013, category), true, `${category} in 2013`);
    }

    // There is no general-expenses VAT deduction in law.
    for (const entry of deductions) {
        assert.ok(!entry.deductions.vatGeneral, `${entry.label}: vatGeneral should not exist`);
    }
});

test('every bar in the ceilings chart has its own color', async () => {
    const { charts } = await ready();
    const chart = charts.filter(
        (c) => /Limites de Deduções/.test(c.options?.plugins?.title?.text || '')
    ).pop();
    assert.ok(chart, 'ceilings chart was never built');

    const seen = new Map();
    for (const d of chart.data.datasets.filter((d) => d.type !== 'line')) {
        const other = seen.get(d.backgroundColor);
        assert.ok(!other, `${d.label} and ${other} share ${d.backgroundColor}`);
        seen.set(d.backgroundColor, d.label);
    }
});

test('the ceilings Total meets the top of the stacked bars', async () => {
    const { calc, charts } = await ready();
    const chart = charts.filter(
        (c) => /Limites de Deduções/.test(c.options?.plugins?.title?.text || '')
    ).pop();
    assert.ok(chart, 'ceilings chart was never built');

    const total = chart.data.datasets.find((d) => d.label === 'Total');
    const bars = chart.data.datasets.filter((d) => d.type !== 'line');
    assert.ok(total, 'missing Total');

    // The VAT sectors share one ceiling, so they are one bar, not one per sector.
    const vatBars = bars.filter((d) => d.label.startsWith('IVA'));
    assert.equal(vatBars.length, 1, `expected one VAT bar, got ${vatBars.map((d) => d.label)}`);
    assert.ok(!chart.data.datasets.some((d) => /limite partilhado/.test(d.label)),
        'the separate shared-ceiling line should be gone');

    for (let i = 0; i < chart.data.labels.length; i++) {
        const stacked = bars.reduce((sum, d) => sum + (d.data[i] || 0), 0);
        assert.ok(
            Math.abs(stacked - total.data[i]) < 1e-6,
            `${chart.data.labels[i]}: bars stack to ${stacked} but Total says ${total.data[i]}`
        );
    }

    // Which sectors were in force still has to be recoverable from the tooltip.
    const vat = vatBars[0];
    const at = (year) => chart.data.labels.indexOf(String(year));
    assert.equal(vat.sectors[at(2012)].length, 0); // array from the VM realm: compare length
    assert.equal(vat.sectors[at(2013)].length, 3);
    assert.equal(vat.sectors[at(2016)].length, 5);
    assert.equal(vat.sectors[at(2026)].length, 8);
    assert.ok(vat.sectors[at(2026)].includes('Restauração'));

    const afterLabel = chart.options.plugins.tooltip.callbacks.afterLabel;
    assert.match(afterLabel({ dataset: vat, dataIndex: at(2026) }), /8 setores/);
    assert.equal(afterLabel({ dataset: total, dataIndex: at(2026) }), undefined);
});

test('legend order does not depend on which years carry a category', async () => {
    const { calc, charts } = await ready();
    const chart = charts.filter(
        (c) => /Limites de Deduções/.test(c.options?.plugins?.title?.text || '')
    ).pop();
    assert.ok(chart, 'ceilings chart was never built');

    const labels = chart.data.datasets.map((d) => d.label).filter((l) => l !== 'Total');
    const at = (name) => labels.indexOf(name);

    // Juros is absent from the most recent years, which is exactly the case that
    // used to push it to the end of the legend beside the VAT rows.
    assert.ok(at('Habitação - Juros') > -1, 'juros missing from the legend');
    assert.ok(at('Habitação - Juros') < at('Habitação - Rendas'), 'juros should precede rendas');
    assert.ok(at('Habitação - Rendas') < at('Lares'));
    assert.ok(at('Saúde') < at('Educação'));

    // Every VAT row sits after every non-VAT row.
    const lastPlain = Math.max(...labels.filter((l) => !l.startsWith('IVA')).map(at));
    const firstVat = Math.min(...labels.filter((l) => l.startsWith('IVA')).map(at));
    assert.ok(lastPlain < firstVat, 'VAT rows should come last');
});

test('chart legends use the human name, never the raw key', async () => {
    const { calc, charts } = await ready();

    const keys = new Set();
    for (const entry of deductions) {
        for (const key of Object.keys(entry.deductions)) keys.add(key);
    }

    for (const key of keys) {
        assert.ok(calc.categoryLabel(key) !== key, `${key}: label fell back to the raw key`);
    }
    for (const config of charts) {
        for (const dataset of config.data.datasets) {
            assert.ok(!keys.has(dataset.label),
                `chart series labelled with the raw key "${dataset.label}"`);
        }
    }

    // The real hazard is a category the NEWEST year no longer carries, because a
    // lookup against deductionsData[0] alone then falls through to the property
    // name. Gyms were that case until Lei 82/2023 turned out to have re-added
    // them, so construct the situation rather than rely on the data having it.
    const newest = calc.deductionsData[0];
    const victim = 'nursingHome';
    const saved = newest.deductions[victim];
    assert.ok(saved, `precondition: ${victim} should exist in ${newest.label}`);
    delete newest.deductions[victim];
    try {
        assert.equal(calc.categoryLabel(victim), saved.name,
            `${victim}: label must resolve from an earlier year`);

        const before = charts.length;
        calc.calculateDeductionsChart();
        const rebuilt = charts[charts.length - 1];
        assert.ok(charts.length > before, 'chart was not rebuilt');
        for (const dataset of rebuilt.data.datasets) {
            assert.ok(dataset.label !== victim,
                `legend fell back to the raw key for ${victim}`);
        }
    } finally {
        newest.deductions[victim] = saved;
    }
});

test('profile chart renders one series per category plus a total', async () => {
    const { calc, charts } = await ready();
    const chart = charts.filter((c) => /cabaz/.test(c.options?.plugins?.title?.text || '')).pop();
    assert.ok(chart, 'profile chart was never built');

    assert.equal(chart.data.labels.length, deductions.length);

    const total = chart.data.datasets.find((d) => d.label === 'Total');
    assert.ok(total, 'missing Total series');

    const parts = chart.data.datasets.filter((d) => d.label !== 'Total');
    for (let i = 0; i < chart.data.labels.length; i++) {
        const summed = parts.reduce((acc, d) => acc + d.data[i], 0);
        assert.ok(
            Math.abs(summed - total.data[i]) < 1e-6,
            `${chart.data.labels[i]}: parts ${summed} != total ${total.data[i]}`
        );
        assert.ok(Number.isFinite(total.data[i]), `${chart.data.labels[i]}: total not finite`);
    }
});

test('profile spending inputs show the stored figure unchanged', async () => {
    const { elements } = await ready();
    const first = profiles.profiles[0];

    // The figure is the spend applied to every year, so nothing converts it on
    // the way into the box. Converting would distort deliberate round numbers,
    // such as the 2 000 EUR per taxpayer that exactly exhausts the PPR cap.
    for (const category of profiles.categories) {
        const shown = parseFloat(elements[`spend_${category}`].value);
        assert.ok(Number.isFinite(shown), `${category}: input not populated`);
        assert.equal(shown, first.spending[category].value, `${category}: shown value was altered`);
    }
});

test('the default PPR entry lands exactly on the cap', async () => {
    const { calc } = await ready();
    for (const profile of profiles.profiles) {
        const taxpayers = profile.household.taxpayers;
        const spend = profile.spending.retirementSavings.value;
        if (!spend) continue; // the retired couple cannot deduct at all

        assert.equal(spend, 2000 * taxpayers, `${profile.id}: should be 2000 per taxpayer`);
        assert.equal(
            calc.deductionFor(byYear[2026], 'retirementSavings', spend, taxpayers),
            400 * taxpayers,
            `${profile.id}: should reach exactly the 400 EUR per-taxpayer cap`
        );
    }
});

test('each spending input explains where its figure came from', async () => {
    const { calc, elements } = await ready();
    const legend = profiles.meta.basisLegend;
    const first = profiles.profiles[0];

    for (const category of profiles.categories) {
        const badge = elements[`basis_${category}`];
        const entry = first.spending[category];
        assert.ok(badge, `${category}: missing basis badge`);

        // The badge shows the basis; hovering it must explain both what that
        // basis means and how this particular figure was arrived at.
        assert.equal(badge.textContent, entry.basis, `${category}: badge text`);
        const note = badge.dataset.note;
        assert.ok(note, `${category}: no hover note`);
        assert.ok(note.includes(legend[entry.basis]), `${category}: missing basis legend`);
        assert.ok(note.includes(entry.note), `${category}: missing value note`);
        assert.ok(badge.getAttribute('aria-label'), `${category}: not exposed to screen readers`);
    }
});

test('sources list one line per year, with every source of that year inside', async () => {
    const { elements } = await ready();
    const brackets = read('tabelas_irs.json');
    const items = elements.sourcesList.children;

    const years = [...new Set([...brackets, ...deductions].map((e) => e.year))]
        .sort((a, b) => b - a);
    assert.equal(items.length, years.length, 'expected exactly one line per year');

    items.forEach((item, i) => {
        const year = years[i];
        const [header, content] = item.children;
        assert.match(header.innerHTML, new RegExp(`<h3>${year}</h3>`), `line ${i} is not ${year}`);

        const regimes = brackets.filter((e) => e.year === year);
        const ded = deductions.find((e) => e.year === year);
        for (const source of [...regimes.map((r) => r.source), ded && ded.source]) {
            if (!source) continue;
            assert.ok(content.innerHTML.includes(source.url), `${year}: missing ${source.url}`);
            assert.ok(content.innerHTML.includes(source.backup), `${year}: missing backup`);
        }
        assert.ok(!/undefined/.test(content.innerHTML), `${year}: renders "undefined"`);

        // A year with several tax regimes gets one group each, told apart by the
        // part of the label after the year.
        const groups = content.innerHTML.match(/<h4>[^<]+<\/h4>/g) || [];
        assert.equal(groups.length, regimes.length + (ded ? 1 : 0), `${year}: group count`);
        if (regimes.length > 1) {
            for (const r of regimes) {
                const tag = r.label.replace(String(year), '').trim();
                assert.ok(content.innerHTML.includes(`Escalões de IRS ${tag}`), `${year}: ${tag}`);
            }
        }
    });
});

test('profiles.json documents the provenance of every value', () => {
    const allowed = new Set(Object.keys(profiles.meta.basisLegend));
    for (const profile of profiles.profiles) {
        assert.ok(profile.household.taxpayers >= 1, `${profile.id}: taxpayers`);
        for (const category of profiles.categories) {
            const entry = profile.spending[category];
            assert.ok(entry, `${profile.id}/${category}: missing`);
            assert.ok(entry.value >= 0, `${profile.id}/${category}: negative`);
            assert.ok(allowed.has(entry.basis), `${profile.id}/${category}: basis "${entry.basis}"`);
            assert.ok(entry.note, `${profile.id}/${category}: missing note`);
        }
    }
});

// --- languages -------------------------------------------------------------

// Language picked for a visitor, without booting the whole page.
function detectFor({ languages, timeZone, search = '', saved = null }) {
    const sandbox = {
        window: {
            location: { search },
            localStorage: { getItem: () => saved, setItem() {} }
        }
    };
    if (languages) sandbox.navigator = { languages, language: languages[0] };
    sandbox.Intl = { DateTimeFormat: () => ({ resolvedOptions: () => ({ timeZone }) }) };
    sandbox.URLSearchParams = URLSearchParams;
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'i18n.js'), 'utf8'), sandbox);
    return vm.runInContext('I18n.lang', sandbox);
}

test('Portuguese unless both the browser language and the time zone say otherwise', () => {
    const cases = [
        [{ languages: ['pt-PT'], timeZone: 'Europe/Berlin' }, 'pt'],
        [{ languages: ['pt-BR'], timeZone: 'America/New_York' }, 'pt'],
        [{ languages: ['en-US', 'pt'], timeZone: 'Europe/London' }, 'pt'],
        [{ languages: ['en-GB'], timeZone: 'Europe/Lisbon' }, 'pt'],
        [{ languages: ['en-GB'], timeZone: 'Atlantic/Azores' }, 'pt'],
        [{ languages: ['en-US'], timeZone: 'America/Sao_Paulo' }, 'pt'],
        [{ languages: ['fr-FR'], timeZone: 'Africa/Luanda' }, 'pt'],
        [{ languages: ['en-GB'], timeZone: 'Europe/London' }, 'en'],
        [{ languages: ['de-DE', 'en'], timeZone: 'Europe/Berlin' }, 'en'],
        [{ languages: ['es-ES'], timeZone: 'Europe/Madrid' }, 'en'],
        // Nothing to go by: stay with the page's own language
        [{ timeZone: 'Europe/London' }, 'pt'],
        // An explicit choice beats detection, in both directions
        [{ languages: ['pt-PT'], timeZone: 'Europe/Lisbon', search: '?lang=en' }, 'en'],
        [{ languages: ['en-GB'], timeZone: 'Europe/London', search: '?lang=pt' }, 'pt'],
        [{ languages: ['pt-PT'], timeZone: 'Europe/Lisbon', saved: 'en' }, 'en'],
        [{ languages: ['en-GB'], timeZone: 'Europe/London', saved: 'pt' }, 'pt'],
        [{ languages: ['en-GB'], timeZone: 'Europe/London', search: '?lang=xx' }, 'en']
    ];
    for (const [visitor, expected] of cases) {
        assert.equal(detectFor(visitor), expected, JSON.stringify(visitor));
    }
});

test('every translatable piece of the page has an English version', () => {
    const { STRINGS } = vm.runInNewContext(
        fs.readFileSync(path.join(ROOT, 'i18n.js'), 'utf8') + '; I18n', {});
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

    for (const [, key] of html.matchAll(/data-i18n="([^"]+)"/g)) {
        assert.ok(STRINGS.en[key], `index.html: no English for ${key}`);
    }
    for (const [, key] of html.matchAll(/data-prefix-key="([^"]+)"/g)) {
        assert.ok(STRINGS.pt[key] && STRINGS.en[key], `index.html: ${key} missing a language`);
    }

    // Strings script.js builds exist in both languages; the English-only ones
    // translate Portuguese that lives in index.html or the data files.
    const englishOnly = /^(html|category|basis|yearLabel)\./;
    const shared = (lang) => Object.keys(STRINGS[lang]).filter((k) => !englishOnly.test(k)).sort();
    assert.deepEqual(shared('en'), shared('pt'));

    for (const entry of deductions) {
        for (const category of Object.keys(entry.deductions)) {
            assert.ok(STRINGS.en[`category.${category}`], `no English name for ${category}`);
        }
    }
    for (const basis of Object.keys(profiles.meta.basisLegend)) {
        assert.ok(STRINGS.en[`basis.${basis}`], `no English badge for ${basis}`);
        assert.ok(profiles.meta.en.basisLegend[basis], `no English legend for ${basis}`);
    }
    for (const profile of profiles.profiles) {
        assert.ok(profile.en && profile.en.name && profile.en.description, `${profile.id}: no English name`);
        for (const category of profiles.categories) {
            const entry = profile.spending[category];
            assert.ok(entry.en && entry.en.note, `${profile.id}/${category}: no English note`);
        }
    }
});

test('an English visitor gets English charts, badges and notes', async () => {
    const { charts, elements, i18n } = await ready({ languages: ['en-GB'], timeZone: 'Europe/London' });
    assert.equal(i18n.lang, 'en');

    const profileChart = charts.filter((c) => c.options.plugins.title.text.startsWith('Deduction actually')).pop();
    assert.ok(profileChart, 'profile chart title is not in English');
    const labels = profileChart.data.datasets.map((d) => d.label);
    assert.ok(labels.includes('Housing'), labels.join(', '));
    assert.ok(labels.includes('Health'), labels.join(', '));

    const first = profiles.profiles[0];
    const badge = elements.basis_health;
    assert.equal(badge.textContent, 'IDEF-derived');
    assert.ok(badge.dataset.note.includes(first.spending.health.en.note));
    assert.ok(badge.dataset.note.includes(profiles.meta.en.basisLegend[first.spending.health.basis]));
    assert.equal(elements.spendLabel_health.textContent, 'Health');

    const proposal = elements.compareYear1Select.children.concat(elements.compareYear2Select.children)
        .map((o) => o.textContent);
    assert.ok(proposal.includes('2026 (Sep)'), proposal.join(', '));
    assert.ok(elements.sourcesList.children[0].children[1].innerHTML.includes('IRS brackets'));
});

test('switching language redraws in place and keeps what the user typed', async () => {
    const { calc, charts, elements, i18n } = await ready();
    assert.equal(i18n.lang, 'pt');

    elements.spend_health.value = '1234';
    calc.readSpendingInputs();
    elements.compareYear1Select.value = '2015';

    i18n.setLang('en');
    const latest = charts[charts.length - 1];
    assert.ok(latest.data.datasets.some((d) => d.label === 'Housing'), 'profile chart not redrawn');
    assert.equal(elements.spend_health.value, '1234');
    assert.equal(calc.currentSpending.health, 1234);
    assert.equal(elements.compareYear1Select.value, '2015');
    assert.equal(elements.spendLabel_health.textContent, 'Health');

    i18n.setLang('pt');
    assert.equal(elements.spendLabel_health.textContent, 'Saúde');
    assert.ok(charts[charts.length - 1].data.datasets.some((d) => d.label === 'Habitação'));
});
