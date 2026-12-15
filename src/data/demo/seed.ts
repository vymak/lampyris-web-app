/*
 * Realistic sample data (Android: DemoSeed.kt): a household with a salary, a mortgage, a car loan, everyday spending
 * and a summer holiday paid in euros. About four months of history (from the first day of the month four months ago
 * up to today), generated deterministically from SEED for a given "today" with the same generator as the Android app
 * (java.util.Random), so both demos show the same transactions. Also object groups ("Domácnost" / "Household",
 * "Spoření" / "Savings"), two rule groups with seven rules and four recurring transactions linked to the matching
 * sample transactions.
 *
 * Texts are Czech or English by the UI language at the time the data is generated; ids, amounts, dates, currencies
 * and the structure are the same in both languages, so all totals are too.
 */
import { Big } from '@/lib/decimal';
import {
  type DateTime, type LocalDate, addDays, addMonths, addYears, dateOf, dayOfWeek, epochMillis, lastOfMonth, localDate,
  makeDateTime, parts, yearMonthOf,
} from '@/lib/dates';
import { pick as tx } from '@/i18n/i18n';
import type {
  Currency, RepetitionType, RuleAction, RuleTrigger, RuleTriggerMoment, SplitDraft, TransactionDraft, TransactionGroup,
  WeekendHandling,
} from '@/domain/models';
import { DemoLedger, KIND } from './ledger';
import {
  type DemoAccount, type DemoBudget, DemoCurrencies, type DemoRepetition, type DemoRuleGroup, type DemoSubscription,
  money, subscriptionOccurrencesUntil,
} from './models';
import { JavaRandom } from './random';

/** Names of the sample data in the CURRENT UI language (compare them with data generated in the same one). */
export const DemoSeed = {
  SEED: 42,
  HISTORY_MONTHS: 4,

  get CHECKING() { return tx('Běžný účet', 'Checking account'); },
  get SAVINGS() { return tx('Spořicí účet', 'Savings account'); },
  get CASH() { return tx('Hotovost', 'Wallet'); },
  get CREDIT_CARD() { return tx('Kreditní karta', 'Credit card'); },
  get EUR_ACCOUNT() { return tx('Eurový účet', 'Euro account'); },
  get MORTGAGE() { return tx('Hypotéka', 'Mortgage'); },
  get CAR_LOAN() { return tx('Půjčka na auto', 'Car loan'); },

  /** Balance of each asset and liability account before the first generated transaction. */
  get OPENING_BALANCES(): Map<string, Big> {
    return new Map([
      [this.CHECKING, new Big('38450.00')],
      [this.SAVINGS, new Big('185000.00')],
      [this.CASH, new Big('2500.00')],
      [this.CREDIT_CARD, new Big('0.00')],
      [this.EUR_ACCOUNT, new Big('120.00')],
      [this.MORTGAGE, new Big('-2350000.00')],
      [this.CAR_LOAN, new Big('-186000.00')],
    ]);
  },

  get CAT_GROCERIES() { return tx('Potraviny', 'Groceries'); },
  get CAT_HOUSING() { return tx('Bydlení', 'Housing'); },
  get CAT_ENERGY() { return tx('Energie', 'Utilities'); },
  get CAT_TRANSPORT() { return tx('Doprava', 'Transportation'); },
  get CAT_RESTAURANTS() { return tx('Restaurace a kavárny', 'Restaurants and cafes'); },
  get CAT_HEALTH() { return tx('Zdraví', 'Health'); },
  get CAT_ENTERTAINMENT() { return tx('Zábava', 'Entertainment'); },
  get CAT_SUBSCRIPTIONS() { return tx('Předplatné', 'Subscriptions'); },
  get CAT_CLOTHES() { return tx('Oblečení', 'Clothing'); },
  get CAT_TOILETRIES() { return tx('Drogerie', 'Toiletries'); },
  get CAT_SALARY() { return tx('Mzda', 'Salary'); },
  get CAT_OTHER() { return tx('Ostatní', 'Other'); },

  get CATEGORIES(): string[] {
    return [
      this.CAT_GROCERIES, this.CAT_HOUSING, this.CAT_ENERGY, this.CAT_TRANSPORT, this.CAT_RESTAURANTS, this.CAT_HEALTH,
      this.CAT_ENTERTAINMENT, this.CAT_SUBSCRIPTIONS, this.CAT_CLOTHES, this.CAT_TOILETRIES, this.CAT_SALARY, this.CAT_OTHER,
    ];
  },

  get BUDGET_FOOD() { return tx('Jídlo', 'Food'); },
  get BUDGET_TRANSPORT() { return tx('Doprava', 'Transportation'); },
  get BUDGET_FUN() { return tx('Zábava', 'Entertainment'); },
  get BUDGET_HOME() { return tx('Domácnost', 'Household'); },

  get TAG_HOLIDAY() { return tx('dovolená', 'vacation'); },
  get TAG_WORK() { return tx('práce', 'work'); },

  get GROUP_HOME() { return tx('Domácnost', 'Household'); },
  get GROUP_SAVINGS() { return tx('Spoření', 'Savings'); },

  get RULE_GROUP_DEFAULT() { return tx('Výchozí pravidla', 'Default rules'); },
  get RULE_GROUP_SHOPPING() { return tx('Nákupy', 'Shopping'); },

  /** Manual rule that files small uncategorised purchases under CAT_OTHER (handy to try test and apply). */
  get RULE_SMALL_PURCHASES() { return tx('Drobné nákupy bez kategorie', 'Small purchases without a category'); },

  get RECURRENCE_MORTGAGE() { return tx('Splátka hypotéky', 'Mortgage payment'); },
  get RECURRENCE_PHONE() { return tx('Mobilní tarif', 'Mobile plan'); },
  get RECURRENCE_INSURANCE() { return tx('Pojištění auta', 'Car insurance'); },
  get RECURRENCE_POCKET_MONEY() { return tx('Kapesné', 'Allowance'); },

  /** Subscriptions that rules link payments to (link_to_bill). */
  get SUBSCRIPTION_PHONE() { return tx('Mobilní tarif', 'Mobile plan'); },
  get SUBSCRIPTION_GYM() { return tx('Posilovna', 'Gym'); },

  /** The sample data for [today], timestamps in the browser's time zone. */
  create(today: LocalDate): DemoLedger {
    return new SeedBuilder(today).build();
  },
};

interface PlannedSubscription {
  subscription: DemoSubscription;
  merchant: DemoAccount;
  payFrom: DemoAccount;
  description: string;
  category: string;
}

interface Options {
  category?: string | null;
  budget?: DemoBudget | null;
  tags?: string[];
  notes?: string | null;
  subscription?: DemoSubscription | null;
  foreignAmount?: Big | null;
}

/** Day of the month as a Kotlin DayOfWeek-style check (1 = Monday ... 7 = Sunday). */
const MONDAY = 1;
const TUESDAY = 2;
const WEDNESDAY = 3;
const THURSDAY = 4;
const FRIDAY = 5;
const SATURDAY = 6;
const SUNDAY = 7;

const monthsBetween = (a: LocalDate, b: LocalDate) => {
  const pa = parts(a);
  const pb = parts(b);
  return (pb.year - pa.year) * 12 + (pb.month - pa.month);
};

class SeedBuilder {
  private readonly ledger = new DemoLedger();
  private readonly random = new JavaRandom(DemoSeed.SEED);
  private readonly start: LocalDate;
  private readonly drafts: TransactionDraft[] = [];
  /** Credit card spending per month ("YYYY-MM"), repaid from the checking account on the 22nd of the next month. */
  private readonly cardSpent = new Map<string, Big>();

  // Descriptions that the seeded rules and recurrences refer to.
  private readonly salaryDescription = tx('Výplata mzdy', 'Salary payment');
  private readonly salaryKeyword = tx('Výplata', 'Salary');
  private readonly fuelDescription = tx('Tankování', 'Fuel');
  private readonly mortgageDescription = tx('Splátka hypotéky', 'Mortgage payment');
  private readonly mortgageNotes = tx('Fixace úrokové sazby na 5 let', 'Interest rate fixed for 5 years');

  private readonly checking: DemoAccount;
  private readonly savings: DemoAccount;
  private readonly cash: DemoAccount;
  private readonly card: DemoAccount;
  private readonly eurAccount: DemoAccount;
  private readonly mortgage: DemoAccount;
  private readonly carLoan: DemoAccount;
  private readonly employer: DemoAccount;
  private readonly bankInterest: DemoAccount;
  private readonly bazaar: DemoAccount;
  private readonly supermarket: DemoAccount;
  private readonly bakery: DemoAccount;
  private readonly fuelStation: DemoAccount;
  private readonly energy: DemoAccount;
  private readonly cafe: DemoAccount;
  private readonly pharmacy: DemoAccount;
  private readonly eshop: DemoAccount;
  private readonly cinema: DemoAccount;
  private readonly bistro: DemoAccount;
  private readonly restaurant: DemoAccount;
  private readonly parking: DemoAccount;
  private readonly drugstore: DemoAccount;
  private readonly clothes: DemoAccount;
  private readonly kiosk: DemoAccount;
  private readonly homeOwners: DemoAccount;
  private readonly concertHall: DemoAccount;
  private readonly streamingService: DemoAccount;
  private readonly phoneOperator: DemoAccount;
  private readonly gym: DemoAccount;
  private readonly insurer: DemoAccount;
  private readonly cloudStorage: DemoAccount;
  private readonly hotel: DemoAccount;
  private readonly trattoria: DemoAccount;
  private readonly seaSupermarket: DemoAccount;
  private readonly gelateria: DemoAccount;
  private readonly seaFuelStation: DemoAccount;
  private readonly budgetFood: DemoBudget;
  private readonly budgetTransport: DemoBudget;
  private readonly budgetFun: DemoBudget;
  private readonly budgetHome: DemoBudget;
  private readonly plannedSubscriptions: PlannedSubscription[];
  private readonly subscriptionDates: [PlannedSubscription, Set<LocalDate>][];

  constructor(private readonly today: LocalDate) {
    const ledger = this.ledger;
    const start = localDate(parts(addMonths(today, -DemoSeed.HISTORY_MONTHS)).year, parts(addMonths(today, -DemoSeed.HISTORY_MONTHS)).month, 1);
    this.start = start;
    // Monthly auto-budget limits (and the opening balance date offered in the account editor) start here.
    ledger.historyStart = start;

    // ---- Object groups ----
    const groupHome = ledger.objectGroupNamed(DemoSeed.GROUP_HOME);
    const groupSavings = ledger.objectGroupNamed(DemoSeed.GROUP_SAVINGS);

    // ---- Asset accounts and liabilities (ids 1-7) ----
    this.checking = this.asset(DemoSeed.CHECKING, 'defaultAsset', 1, DemoCurrencies.CZK, groupHome.id);
    this.savings = this.asset(DemoSeed.SAVINGS, 'savingAsset', 2, DemoCurrencies.CZK, groupSavings.id);
    this.cash = this.asset(DemoSeed.CASH, 'cashWalletAsset', 3, DemoCurrencies.CZK, groupHome.id);
    this.card = this.asset(DemoSeed.CREDIT_CARD, 'ccAsset', 4, DemoCurrencies.CZK, groupHome.id);
    this.eurAccount = this.asset(DemoSeed.EUR_ACCOUNT, 'defaultAsset', 5, DemoCurrencies.EUR, null);
    this.mortgage = ledger.addAccount({
      name: DemoSeed.MORTGAGE,
      type: 'LIABILITY',
      openingBalance: this.opening(DemoSeed.MORTGAGE),
      liabilityType: 'mortgage',
      liabilityDirection: 'debit',
      // The flat itself is not tracked, so (like many Firefly III users) the mortgage is left out of net worth.
      includeInNetWorth: false,
      notes: tx(
        'Úroková sazba 4,59 % p. a., fixace na 5 let. Nezapočítává se do čistého jmění (byt není evidovaný).',
        'Interest rate 4.59% p.a., fixed for 5 years. Not included in net worth (the flat itself is not tracked).',
      ),
      order: 1,
    });
    this.carLoan = ledger.addAccount({
      name: DemoSeed.CAR_LOAN,
      type: 'LIABILITY',
      openingBalance: this.opening(DemoSeed.CAR_LOAN),
      liabilityType: 'loan',
      liabilityDirection: 'debit',
      notes: tx('Spotřebitelský úvěr na ojeté auto.', 'Consumer loan for a used car.'),
      order: 2,
    });

    // Details shown by the account editor: bank details, the card's payment day and the interest of the loans.
    ledger.replaceAccount(this.checking.id, (a) => ({ ...a, accountNumber: '2801234567/2010', iban: 'CZ1120100000002801234567', bic: 'FIOBCZPPXXX' }));
    ledger.replaceAccount(this.savings.id, (a) => ({ ...a, accountNumber: '2801234575/2010', iban: 'CZ8620100000002801234575', bic: 'FIOBCZPPXXX' }));
    ledger.replaceAccount(this.card.id, (a) => ({ ...a, monthlyPaymentDate: localDate(parts(start).year, parts(start).month, 22) }));
    ledger.replaceAccount(this.mortgage.id, (a) => ({ ...a, interest: new Big('4.59'), interestPeriod: 'yearly' }));
    ledger.replaceAccount(this.carLoan.id, (a) => ({ ...a, interest: new Big('6.9'), interestPeriod: 'yearly' }));

    // ---- Revenue accounts ----
    this.employer = ledger.addAccount({ name: tx('Zaměstnavatel s.r.o.', 'Employer Ltd.'), type: 'REVENUE' });
    this.bankInterest = ledger.addAccount({ name: tx('Úroky banky', 'Bank interest'), type: 'REVENUE' });
    this.bazaar = ledger.addAccount({ name: tx('Prodej na bazaru', 'Second-hand sales'), type: 'REVENUE' });

    // ---- Expense accounts (fictional merchants; rules match "Supermarket", "Pekárna"/"Bakery", "Fitness") ----
    this.supermarket = this.expense(tx('Supermarket Lípa', 'Linden Supermarket'));
    this.bakery = this.expense(tx('Pekárna U Mlýna', 'Bakery by the Mill'));
    this.fuelStation = this.expense(tx('Čerpací stanice Sever', 'Northgate Fuel Station'));
    this.energy = this.expense(tx('Elektrárna Jih', 'Southern Energy'));
    this.cafe = this.expense(tx('Kavárna Kotva', 'Anchor Cafe'));
    this.pharmacy = this.expense(tx('Lékárna Na Rohu', 'Corner Pharmacy'));
    this.eshop = this.expense(tx('E-shop Domov', 'HomeStore Online'));
    this.cinema = this.expense(tx('Kino Svět', 'Globe Cinema'));
    this.bistro = this.expense(tx('Bistro Na Nábřeží', 'Riverside Bistro'));
    this.restaurant = this.expense(tx('Restaurace Na Kopečku', 'Hilltop Restaurant'));
    this.parking = this.expense(tx('Městská parkoviště', 'City Parking'));
    this.drugstore = this.expense(tx('Drogerie Květ', 'Blossom Drugstore'));
    this.clothes = this.expense(tx('Módní dům Lada', 'Maple Fashion House'));
    this.kiosk = this.expense(tx('Trafika U Nádraží', 'Station Newsstand'));
    this.homeOwners = this.expense(tx('SVJ Lipová', 'Linden Court Owners Association'));
    this.concertHall = this.expense(tx('Koncertní síň Harmonie', 'Harmony Concert Hall'));
    this.streamingService = this.expense(tx('Filmotéka Online', 'CineStream Online'));
    this.phoneOperator = this.expense(tx('Mobilní operátor Vlna', 'Wave Mobile'));
    this.gym = this.expense(tx('Fitness Hvězda', 'Star Fitness'));
    this.insurer = this.expense(tx('Pojišťovna Jistota', 'Steady Insurance'));
    this.cloudStorage = this.expense(tx('Datové úložiště Mrak', 'Nimbus Cloud Storage'), DemoCurrencies.EUR);
    this.hotel = this.expense('Hotel Laguna', DemoCurrencies.EUR);
    this.trattoria = this.expense('Trattoria Mare', DemoCurrencies.EUR);
    this.seaSupermarket = this.expense('Supermercato Sole', DemoCurrencies.EUR);
    this.gelateria = this.expense('Gelateria Onda', DemoCurrencies.EUR);
    this.seaFuelStation = this.expense(tx('Čerpací stanice Riviera', 'Riviera Fuel Station'), DemoCurrencies.EUR);

    // ---- Categories, budgets, tags ----
    const household = new Set([DemoSeed.CAT_GROCERIES, DemoSeed.CAT_HOUSING, DemoSeed.CAT_ENERGY, DemoSeed.CAT_TOILETRIES]);
    for (const name of DemoSeed.CATEGORIES) ledger.addCategory(name, null, household.has(name) ? groupHome.id : null);

    this.budgetFood = ledger.addBudget(DemoSeed.BUDGET_FOOD, new Big('9000'), tx('Nákupy potravin, pečivo a kavárny.', 'Groceries, bread and cafes.'));
    this.budgetTransport = ledger.addBudget(DemoSeed.BUDGET_TRANSPORT, new Big('3500'), tx('Pohonné hmoty a parkování.', 'Fuel and parking.'));
    this.budgetFun = ledger.addBudget(DemoSeed.BUDGET_FUN, new Big('2000'), tx('Kino, koncerty a večeře venku.', 'Cinema, concerts and dinners out.'));
    this.budgetHome = ledger.addBudget(DemoSeed.BUDGET_HOME, new Big('4000'), tx('Drogerie a vybavení domácnosti.', 'Toiletries and household goods.'));

    ledger.addTag(DemoSeed.TAG_HOLIDAY, tx('Letní dovolená u moře', 'Summer vacation by the sea'));
    ledger.addTag(DemoSeed.TAG_WORK, tx('Pracovní obědy a odměny', 'Business lunches and bonuses'));

    // ---- Subscriptions ----
    const dayOf = (date: LocalDate, day: number) => localDate(parts(date).year, parts(date).month, day);
    this.plannedSubscriptions = [
      {
        subscription: ledger.addSubscription({
          name: tx('Streamovací služba', 'Streaming service'),
          amount: new Big('259'),
          date: dayOf(addMonths(start, -14), 7),
          repeatFrequency: 'monthly',
          notes: tx('Rodinný tarif', 'Family plan'),
          groupId: groupHome.id,
        }),
        merchant: this.streamingService,
        payFrom: this.card,
        description: tx('Předplatné streamovací služby', 'Streaming subscription'),
        category: DemoSeed.CAT_SUBSCRIPTIONS,
      },
      {
        subscription: ledger.addSubscription({
          name: DemoSeed.SUBSCRIPTION_PHONE,
          amount: new Big('449'),
          date: dayOf(addMonths(start, -30), 12),
          repeatFrequency: 'monthly',
          notes: tx('Neomezené volání a 20 GB dat', 'Unlimited calls and 20 GB of data'),
          groupId: groupHome.id,
        }),
        merchant: this.phoneOperator,
        payFrom: this.checking,
        description: tx('Mobilní tarif', 'Mobile plan'),
        category: DemoSeed.CAT_SUBSCRIPTIONS,
      },
      {
        subscription: ledger.addSubscription({
          name: DemoSeed.SUBSCRIPTION_GYM,
          amount: new Big('890'),
          date: dayOf(addMonths(start, -5), 1),
          repeatFrequency: 'monthly',
        }),
        merchant: this.gym,
        payFrom: this.checking,
        description: tx('Členství v posilovně', 'Gym membership'),
        category: DemoSeed.CAT_SUBSCRIPTIONS,
      },
      {
        subscription: ledger.addSubscription({
          name: tx('Pojištění auta', 'Car insurance'),
          amount: new Big('8400'),
          date: addYears(addDays(start, 52), -2),
          repeatFrequency: 'yearly',
          notes: tx('Povinné ručení a havarijní pojištění', 'Liability and collision coverage'),
        }),
        merchant: this.insurer,
        payFrom: this.checking,
        description: tx('Pojištění auta', 'Car insurance'),
        category: DemoSeed.CAT_TRANSPORT,
      },
    ];
    this.subscriptionDates = this.plannedSubscriptions.map((planned) => [
      planned,
      new Set(subscriptionOccurrencesUntil(planned.subscription, today).filter((d) => d >= start)),
    ]);

    // ---- Piggy banks ----
    ledger.addPiggyBank({
      name: tx('Dovolená u moře', 'Seaside vacation'),
      targetAmount: new Big('40000'),
      startDate: start,
      targetDate: addMonths(today, 6),
      savedByAccount: [[this.savings.id, new Big('18500')]],
      notes: tx('Léto u moře pro celou rodinu.', 'A summer by the sea for the whole family.'),
      groupId: groupSavings.id,
    });
    ledger.addPiggyBank({
      name: tx('Nový notebook', 'New laptop'),
      targetAmount: new Big('30000'),
      startDate: addMonths(start, 1),
      targetDate: addMonths(today, 3),
      savedByAccount: [[this.checking.id, new Big('4000')], [this.savings.id, new Big('8300')]],
      groupId: groupHome.id,
    });
    ledger.addPiggyBank({
      name: tx('Rezerva', 'Emergency fund'),
      targetAmount: null,
      startDate: start,
      targetDate: null,
      savedByAccount: [[this.savings.id, new Big('25000')]],
      notes: tx('Finanční polštář na nečekané výdaje.', 'A cushion for unexpected expenses.'),
      groupId: groupSavings.id,
    });
  }

  build(): DemoLedger {
    for (let day = this.start; day <= this.today; day = addDays(day, 1)) this.generateDay(day);
    this.ensureEntertainmentOverspent();
    const sorted = this.drafts.map((d) => ({ d, millis: epochMillis(d.splits[0].date) })).sort((a, b) => a.millis - b.millis);
    for (const { d } of sorted) this.ledger.createTrustedGroup(d);
    this.seedRules();
    this.seedRecurrences();
    return this.ledger;
  }

  // -----------------------------------------------------------------------------------------------------------------
  // Rules

  /** Trigger values match the generated descriptions and merchants in both languages. */
  private seedRules(): void {
    const defaults = this.ruleGroup(DemoSeed.RULE_GROUP_DEFAULT, tx('Pravidla pro každou novou transakci.', 'Rules for every new transaction.'));
    const shopping = this.ruleGroup(
      DemoSeed.RULE_GROUP_SHOPPING,
      tx('Kategorie a rozpočty běžných nákupů.', 'Categories and budgets for everyday shopping.'),
    );
    const trigger = (type: string, value: string, prohibited = false): RuleTrigger => ({ type, value, prohibited, active: true, stopProcessing: false });
    const action = (type: string, value: string): RuleAction => ({ type, value, active: true, stopProcessing: false });

    this.rule(defaults, this.salaryDescription,
      tx('Mzda od zaměstnavatele patří do kategorie Mzda.', 'Pay from the employer goes to the Salary category.'),
      [trigger('description_contains', this.salaryKeyword), trigger('transaction_type', 'deposit')],
      [action('set_category', DemoSeed.CAT_SALARY)]);
    this.rule(defaults, DemoSeed.SUBSCRIPTION_PHONE,
      tx('Spáruje platbu s předplatným Mobilní tarif.', 'Links the payment to the Mobile plan subscription.'),
      [trigger('destination_account_is', this.phoneOperator.name)],
      [action('set_category', DemoSeed.CAT_SUBSCRIPTIONS), action('link_to_bill', DemoSeed.SUBSCRIPTION_PHONE)],
      { stopProcessing: true });
    this.rule(defaults, DemoSeed.SUBSCRIPTION_GYM, null,
      [trigger('destination_account_contains', 'Fitness')],
      [action('set_category', DemoSeed.CAT_SUBSCRIPTIONS), action('link_to_bill', DemoSeed.SUBSCRIPTION_GYM)]);
    this.rule(defaults, DemoSeed.RULE_SMALL_PURCHASES,
      tx('Výdaje do 200 Kč bez kategorie zařadí do kategorie Ostatní.', 'Files uncategorised expenses under CZK 200 in the Other category.'),
      [trigger('has_no_category', 'true'), trigger('transaction_type', 'withdrawal'), trigger('amount_less', '200')],
      [action('set_category', DemoSeed.CAT_OTHER)],
      { moment: 'manual-activation' });
    this.rule(shopping, 'Supermarket',
      tx('Nákupy v supermarketu: Potraviny a rozpočet Jídlo.', 'Supermarket shopping: Groceries and the Food budget.'),
      [trigger('description_contains', 'Supermarket'), trigger('destination_account_contains', 'Supermarket')],
      [action('set_category', DemoSeed.CAT_GROCERIES), action('set_budget', DemoSeed.BUDGET_FOOD)],
      { strict: false });
    const bakeryPrefix = tx('Pekárna', 'Bakery');
    this.rule(shopping, bakeryPrefix, null,
      [trigger('destination_account_starts', bakeryPrefix)],
      [action('set_category', DemoSeed.CAT_GROCERIES), action('set_budget', DemoSeed.BUDGET_FOOD)]);
    this.rule(shopping, tx('Tankování mimo dovolenou', 'Everyday fuel'),
      tx('Tankování kromě cest na dovolenou jde do rozpočtu Doprava.', 'Fuel, except on vacation trips, goes to the Transportation budget.'),
      [trigger('description_contains', this.fuelDescription), trigger('tag_is', DemoSeed.TAG_HOLIDAY, true)],
      [action('set_category', DemoSeed.CAT_TRANSPORT), action('set_budget', DemoSeed.BUDGET_TRANSPORT)]);
  }

  private ruleGroup(title: string, description: string): DemoRuleGroup {
    const group: DemoRuleGroup = {
      id: this.ledger.nextId(KIND.RULE_GROUP),
      title,
      description,
      order: this.ledger.ruleGroups.length + 1,
      active: true,
    };
    this.ledger.ruleGroups.push(group);
    return group;
  }

  private rule(
    group: DemoRuleGroup,
    title: string,
    description: string | null,
    triggers: RuleTrigger[],
    actions: RuleAction[],
    options: { strict?: boolean; stopProcessing?: boolean; moment?: RuleTriggerMoment } = {},
  ): void {
    this.ledger.rules.push({
      id: this.ledger.nextId(KIND.RULE),
      groupId: group.id,
      title,
      description,
      order: this.ledger.rules.filter((r) => r.groupId === group.id).length + 1,
      active: true,
      strict: options.strict ?? true,
      stopProcessing: options.stopProcessing ?? false,
      moment: options.moment ?? 'store-journal',
      triggers,
      actions,
    });
  }

  // -----------------------------------------------------------------------------------------------------------------
  // Recurring transactions

  private seedRecurrences(): void {
    const phone = this.plannedSubscriptions.find((p) => p.merchant === this.phoneOperator)!.subscription;
    const insurance = this.plannedSubscriptions.find((p) => p.merchant === this.insurer)!.subscription;
    const mortgageFirst = localDate(parts(addMonths(this.start, -26)).year, parts(addMonths(this.start, -26)).month, 15);
    this.recurrence({
      title: DemoSeed.RECURRENCE_MORTGAGE,
      description: tx('Měsíční splátka hypotéky z běžného účtu.', 'Monthly mortgage payment from the checking account.'),
      firstDate: mortgageFirst,
      repeatUntil: addYears(mortgageFirst, 25),
      repetition: this.repetition('monthly', '15', 1),
      amount: new Big('14850'),
      transactionDescription: this.mortgageDescription,
      source: this.checking,
      destination: this.mortgage,
      category: DemoSeed.CAT_HOUSING,
      notes: tx('Fixace úrokové sazby na 5 let.', 'Interest rate fixed for 5 years.'),
      createdFrom: (g) => g.splits[0].description === this.mortgageDescription && g.splits[0].destinationId === this.mortgage.id,
    });
    this.recurrence({
      title: DemoSeed.RECURRENCE_PHONE,
      description: tx(
        'Platba za mobilní tarif; o víkendu se platí už v pátek.',
        'Mobile plan payment; on a weekend it is paid on the Friday before.',
      ),
      firstDate: phone.date,
      repetition: this.repetition('monthly', String(parts(phone.date).day), 3),
      amount: phone.amountMax,
      transactionDescription: tx('Mobilní tarif', 'Mobile plan'),
      source: this.checking,
      destination: this.phoneOperator,
      category: DemoSeed.CAT_SUBSCRIPTIONS,
      subscription: phone,
      createdFrom: (g) => g.splits[0].subscriptionId === phone.id,
    });
    this.recurrence({
      title: DemoSeed.RECURRENCE_INSURANCE,
      description: tx(
        'Roční pojistné za auto; připadne-li na víkend, platí se v pondělí.',
        'Yearly car insurance premium; paid on the Monday after when it falls on a weekend.',
      ),
      firstDate: insurance.date,
      repetition: this.repetition('yearly', insurance.date, 4),
      amount: insurance.amountMax,
      transactionDescription: tx('Pojištění auta', 'Car insurance'),
      source: this.checking,
      destination: this.insurer,
      category: DemoSeed.CAT_TRANSPORT,
      subscription: insurance,
      createdFrom: (g) => g.splits[0].subscriptionId === insurance.id,
    });
    const pocketMoney = this.ledger.addAccount({ name: tx('Kapesné', 'Allowance'), type: 'EXPENSE' });
    this.recurrence({
      title: DemoSeed.RECURRENCE_POCKET_MONEY,
      description: tx('Týdenní kapesné pro děti do konce pololetí.', 'Weekly allowance for the children until the end of the school term.'),
      firstDate: addDays(this.today, 1),
      nrOfRepetitions: 26,
      repetition: this.repetition('weekly', String(FRIDAY), 1),
      amount: new Big('200'),
      transactionDescription: tx('Kapesné', 'Allowance'),
      source: this.cash,
      destination: pocketMoney,
      category: DemoSeed.CAT_OTHER,
      tags: [tx('kapesné', 'allowance')],
      applyRules: false,
      createdFrom: () => false,
    });
  }

  private repetition(type: RepetitionType, moment: string, weekend: WeekendHandling): DemoRepetition {
    return { id: this.ledger.nextId(KIND.REPETITION), type, moment, skip: 0, weekend };
  }

  /** Adds a withdrawal recurrence and links the sample transactions matching [createdFrom] to it. */
  private recurrence(r: {
    title: string;
    description: string;
    firstDate: LocalDate;
    repetition: DemoRepetition;
    amount: Big;
    transactionDescription: string;
    source: DemoAccount;
    destination: DemoAccount;
    category: string;
    repeatUntil?: LocalDate | null;
    nrOfRepetitions?: number | null;
    subscription?: DemoSubscription | null;
    tags?: string[];
    notes?: string | null;
    applyRules?: boolean;
    createdFrom: (group: TransactionGroup) => boolean;
  }): void {
    const ledger = this.ledger;
    const id = ledger.nextId(KIND.RECURRENCE);
    const linked = ledger.groups.filter((g) => g.splits.length === 1 && r.createdFrom(g));
    for (const g of linked) ledger.recurrenceOfGroup.set(g.id, id);
    const latest = linked.map((g) => dateOf(g.splits[0].date)).sort().pop() ?? null;
    ledger.recurrences.push({
      id,
      type: 'WITHDRAWAL',
      title: r.title,
      description: r.description,
      firstDate: r.firstDate,
      latestDate: latest,
      repeatUntil: r.repeatUntil ?? null,
      nrOfRepetitions: r.nrOfRepetitions ?? null,
      applyRules: r.applyRules ?? true,
      active: true,
      notes: r.notes ?? null,
      repetitions: [r.repetition],
      transactions: [
        {
          id: ledger.nextId(KIND.RECURRENCE_TRANSACTION),
          amount: money(r.amount),
          currency: r.source.currency,
          foreignAmount: null,
          foreignCurrency: null,
          description: r.transactionDescription,
          sourceId: r.source.id,
          destinationId: r.destination.id,
          categoryId: ledger.categories.find((c) => c.name === r.category)!.id,
          budgetId: null,
          subscriptionId: r.subscription?.id ?? null,
          piggyBankId: null,
          tags: r.tags ?? [],
        },
      ],
    });
    ledger.invalidate();
  }

  // -----------------------------------------------------------------------------------------------------------------

  private generateDay(day: LocalDate): void {
    const { day: dayOfMonth } = parts(day);
    const dow = dayOfWeek(day);
    const monthIndex = monthsBetween(this.start, day);

    // Income and fixed payments.
    if (day === this.salaryDate(day)) {
      const salary = new Big(51_820 + this.random.nextInt(821));
      this.deposit(this.at(day, 7, 30), salary, this.salaryDescription, this.employer, this.checking, DemoSeed.CAT_SALARY);
    }
    if (monthIndex === 1 && dayOfMonth === 15) {
      this.deposit(this.at(day, 8, 15), new Big('8500'), tx('Mimořádná odměna', 'Bonus'), this.employer, this.checking, DemoSeed.CAT_SALARY, {
        tags: [DemoSeed.TAG_WORK],
        notes: tx('Odměna za dokončený projekt', 'Bonus for a finished project'),
      });
    }
    if (dayOfMonth === 3) {
      this.withdrawal(this.at(day, 6, 20), new Big('2.99'), tx('Cloudové úložiště', 'Cloud storage'), this.eurAccount, this.cloudStorage, {
        category: DemoSeed.CAT_SUBSCRIPTIONS,
      });
    }
    if (dayOfMonth === 6) {
      this.transfer(this.at(day, 9, 0), new Big('5000'), tx('Pravidelné spoření', 'Regular savings'), this.checking, this.savings);
    }
    if (dayOfMonth === 8) {
      this.transfer(this.at(day, 17, 40), new Big('1500'), tx('Výběr z bankomatu', 'Cash withdrawal'), this.checking, this.cash);
    }
    if (dayOfMonth === 15) {
      this.withdrawal(this.at(day, 6, 0), new Big('14850'), this.mortgageDescription, this.checking, this.mortgage, {
        category: DemoSeed.CAT_HOUSING,
        notes: this.mortgageNotes,
      });
    }
    if (dayOfMonth === 18) {
      this.withdrawal(this.at(day, 6, 5), new Big('3450'), tx('Záloha na elektřinu a plyn', 'Monthly energy payment'), this.checking, this.energy, {
        category: DemoSeed.CAT_ENERGY,
      });
    }
    if (dayOfMonth === 20) {
      this.withdrawal(this.at(day, 6, 10), new Big('4990'), tx('Splátka půjčky na auto', 'Car loan payment'), this.checking, this.carLoan, {
        category: DemoSeed.CAT_TRANSPORT,
      });
    }
    if (dayOfMonth === 22) {
      const owed = this.cardSpent.get(yearMonthOf(addMonths(localDate(parts(day).year, parts(day).month, 1), -1)));
      if (owed != null && owed.gt(0)) {
        this.transfer(this.at(day, 10, 0), owed, tx('Splátka kreditní karty', 'Credit card repayment'), this.checking, this.card);
      }
    }
    if (dayOfMonth === 25) {
      this.withdrawal(
        this.at(day, 6, 15), new Big('2150'), tx('Příspěvek do fondu oprav', 'Building repair fund contribution'), this.checking, this.homeOwners,
        { category: DemoSeed.CAT_HOUSING },
      );
    }
    if (monthIndex === 2 && dayOfMonth === 26) {
      this.transfer(this.at(day, 9, 30), new Big('3000'), tx('Mimořádné spoření', 'Extra savings'), this.checking, this.savings);
    }
    if (day === lastOfMonth(day)) {
      const interest = new Big(180 + this.random.nextInt(141));
      this.deposit(this.at(day, 23, 0), interest, tx('Připsané úroky', 'Interest credited'), this.bankInterest, this.savings, DemoSeed.CAT_OTHER);
    }
    if (monthIndex === 0 && dayOfMonth === 17) {
      this.deposit(this.at(day, 16, 20), new Big('420'), tx('Prodej knih', 'Book sale'), this.bazaar, this.cash, DemoSeed.CAT_OTHER);
    }
    if (monthIndex === 2 && dayOfMonth === 9) {
      this.deposit(this.at(day, 18, 45), new Big('3500'), tx('Prodej kola', 'Bike sale'), this.bazaar, this.checking, DemoSeed.CAT_OTHER, {
        notes: tx('Starší horské kolo', 'An older mountain bike'),
      });
    }
    for (const [planned, dates] of this.subscriptionDates) {
      if (dates.has(day)) {
        this.withdrawal(this.at(day, 6, 30), planned.subscription.amountMax, planned.description, planned.payFrom, planned.merchant, {
          category: planned.category,
          subscription: planned.subscription,
        });
      }
    }

    // Summer holiday at the sea in the second month, paid in euros.
    const onHoliday = monthIndex === 1 && dayOfMonth >= 10 && dayOfMonth <= 15;
    if (monthIndex === 1) this.holiday(day);
    if (onHoliday) return;

    // Everyday spending. Keep the order of every random draw: it decides all the generated data.
    switch (dow) {
      case SATURDAY:
        if (dayOfMonth <= 7) this.bigShopping(day);
        else this.groceries(day, 750, 1350);
        break;
      case MONDAY:
        if (this.chance(0.5)) this.groceries(day, 150, 520);
        break;
      case WEDNESDAY:
        if (this.chance(0.7)) this.groceries(day, 150, 520);
        break;
      case FRIDAY:
        if (this.chance(0.4)) this.groceries(day, 150, 520);
        break;
    }
    const bakeryDay = dow === TUESDAY || dow === THURSDAY || dow === SATURDAY;
    if (bakeryDay && this.chance(0.5)) {
      const date = this.time(day, 7, 9);
      this.withdrawal(date, this.price(39, 165), tx('Pečivo', 'Bread and pastries'), this.cash, this.bakery, {
        category: DemoSeed.CAT_GROCERIES,
        budget: this.budgetFood,
      });
    }
    const cafeChance = dow === TUESDAY || dow === FRIDAY ? 0.4 : dow === SUNDAY ? 0.3 : 0.0;
    if (this.chance(cafeChance)) {
      const from = this.chance(0.3) ? this.cash : this.checking;
      const date = this.time(day, 9, 17);
      this.withdrawal(date, this.price(65, 210), tx('Káva a zákusek', 'Coffee and cake'), from, this.cafe, {
        category: DemoSeed.CAT_RESTAURANTS,
        budget: this.budgetFood,
      });
    }
    if (dow === THURSDAY && this.chance(0.45)) {
      const date = this.time(day, 11, 14);
      this.withdrawal(date, this.price(189, 340), tx('Pracovní oběd', 'Business lunch'), this.checking, this.bistro, {
        category: DemoSeed.CAT_RESTAURANTS,
        budget: this.budgetFood,
        tags: [DemoSeed.TAG_WORK],
      });
    }
    if (dow === SATURDAY && this.chance(0.25)) {
      const date = this.time(day, 18, 22);
      this.withdrawal(date, this.price(480, 1150), tx('Večeře', 'Dinner'), this.checking, this.restaurant, {
        category: DemoSeed.CAT_RESTAURANTS,
        budget: this.budgetFun,
      });
    }
    if (dayOfMonth === 6 || dayOfMonth === 21 || (dayOfMonth === 13 && this.chance(0.5))) {
      const date = this.time(day, 7, 20);
      this.withdrawal(date, this.price(950, 1450), this.fuelDescription, this.card, this.fuelStation, {
        category: DemoSeed.CAT_TRANSPORT,
        budget: this.budgetTransport,
      });
    }
    if (dow === FRIDAY && this.chance(0.3)) {
      const date = this.time(day, 8, 19);
      this.withdrawal(date, this.price(40, 120), tx('Parkovné', 'Parking'), this.checking, this.parking, {
        category: DemoSeed.CAT_TRANSPORT,
        budget: this.budgetTransport,
      });
    }
    if ((dow === FRIDAY || dow === SATURDAY) && this.chance(0.2)) {
      const date = this.time(day, 17, 21);
      this.withdrawal(date, this.price(338, 458), tx('Vstupenky do kina', 'Cinema tickets'), this.checking, this.cinema, {
        category: DemoSeed.CAT_ENTERTAINMENT,
        budget: this.budgetFun,
      });
    }
    const isSunday = dow === SUNDAY;
    if (!isSunday && this.chance(0.08)) {
      const date = this.time(day, 8, 19);
      this.withdrawal(date, this.price(89, 540), tx('Léky a vitamíny', 'Medicine and vitamins'), this.checking, this.pharmacy, {
        category: DemoSeed.CAT_HEALTH,
      });
    }
    if (!isSunday && this.chance(0.06)) {
      const date = this.time(day, 10, 19);
      this.withdrawal(date, this.price(149, 520), tx('Drogerie', 'Toiletries'), this.checking, this.drugstore, {
        category: DemoSeed.CAT_TOILETRIES,
        budget: this.budgetHome,
      });
    }
    if (this.chance(0.04)) {
      const date = this.time(day, 12, 23);
      this.withdrawal(date, this.price(390, 2490), tx('Objednávka z e-shopu', 'Online order'), this.card, this.eshop, {
        category: DemoSeed.CAT_OTHER,
        budget: this.budgetHome,
      });
    }
    if (!isSunday && this.chance(0.03)) {
      const date = this.time(day, 10, 19);
      this.withdrawal(date, this.price(590, 2490), tx('Nové oblečení', 'New clothes'), this.card, this.clothes, {
        category: DemoSeed.CAT_CLOTHES,
      });
    }
    if (this.chance(0.05)) {
      const date = this.time(day, 7, 19);
      this.withdrawal(date, this.price(35, 120), tx('Noviny a drobnosti', 'Newspapers and snacks'), this.cash, this.kiosk, { category: null });
    }
  }

  private holiday(day: LocalDate): void {
    const tags = [DemoSeed.TAG_HOLIDAY];
    switch (parts(day).day) {
      case 9:
        this.transfer(this.at(day, 20, 15), new Big('12175'), tx('Dobití eurového účtu', 'Euro account top-up'), this.checking, this.eurAccount, {
          foreignAmount: new Big('500'),
          tags,
        });
        break;
      case 10:
        this.withdrawal(this.at(day, 6, 40), new Big('1690'), tx('Tankování před cestou', 'Fuel before the trip'), this.card, this.fuelStation, {
          category: DemoSeed.CAT_TRANSPORT,
          budget: this.budgetTransport,
          tags,
        });
        break;
      case 11:
        this.withdrawal(this.at(day, 15, 0), new Big('286'), tx('Ubytování', 'Accommodation'), this.eurAccount, this.hotel, {
          category: DemoSeed.CAT_ENTERTAINMENT,
          tags,
        });
        this.withdrawal(this.at(day, 20, 30), new Big('48.50'), tx('Večeře', 'Dinner'), this.eurAccount, this.trattoria, {
          category: DemoSeed.CAT_RESTAURANTS,
          tags,
        });
        break;
      case 12:
        this.withdrawal(this.at(day, 10, 15), new Big('36.80'), tx('Nákup potravin', 'Grocery shopping'), this.eurAccount, this.seaSupermarket, {
          category: DemoSeed.CAT_GROCERIES,
          tags,
        });
        break;
      case 13:
        this.withdrawal(this.at(day, 16, 5), new Big('8.40'), tx('Zmrzlina', 'Ice cream'), this.eurAccount, this.gelateria, {
          category: DemoSeed.CAT_RESTAURANTS,
          tags,
        });
        break;
      case 14:
        this.withdrawal(this.at(day, 9, 50), new Big('71.20'), this.fuelDescription, this.eurAccount, this.seaFuelStation, {
          category: DemoSeed.CAT_TRANSPORT,
          tags,
        });
        break;
      case 15:
        this.withdrawal(this.at(day, 21, 0), new Big('54.90'), tx('Večeře', 'Dinner'), this.eurAccount, this.trattoria, {
          category: DemoSeed.CAT_RESTAURANTS,
          tags,
          notes: tx('Poslední večer u moře', 'Last evening by the sea'),
        });
        break;
    }
  }

  private groceries(day: LocalDate, min: number, max: number): void {
    const date = this.time(day, 8, 20);
    this.withdrawal(date, this.price(min, max), tx('Nákup potravin', 'Grocery shopping'), this.checking, this.supermarket, {
      category: DemoSeed.CAT_GROCERIES,
      budget: this.budgetFood,
    });
  }

  /** The big shopping trip on the first Saturday of the month, split into food and household goods. */
  private bigShopping(day: LocalDate): void {
    const date = this.time(day, 9, 12);
    const food = this.price(820, 1480);
    const household = this.price(180, 420);
    this.add({
      type: 'WITHDRAWAL',
      groupTitle: tx('Velký nákup', 'Big grocery run'),
      splits: [
        {
          date,
          amount: food,
          description: tx('Potraviny na týden', 'Food for the week'),
          sourceId: this.checking.id,
          destinationId: this.supermarket.id,
          categoryName: DemoSeed.CAT_GROCERIES,
          budgetId: this.budgetFood.id,
          tags: [],
        },
        {
          date,
          amount: household,
          description: tx('Čisticí prostředky a drogerie', 'Cleaning supplies and toiletries'),
          sourceId: this.checking.id,
          destinationId: this.supermarket.id,
          categoryName: DemoSeed.CAT_TOILETRIES,
          budgetId: this.budgetHome.id,
          tags: [],
        },
      ],
    });
  }

  /** Makes sure the entertainment budget is overspent in the current month (nice for screenshots). */
  private ensureEntertainmentOverspent(): void {
    const monthStart = localDate(parts(this.today).year, parts(this.today).month, 1);
    let spent = new Big(0);
    for (const draft of this.drafts) {
      for (const split of draft.splits) {
        if (split.budgetId !== this.budgetFun.id) continue;
        const date = dateOf(split.date);
        if (date >= monthStart && date <= this.today) spent = spent.plus(split.amount);
      }
    }
    const candidate = this.budgetFun.autoAmount!.minus(spent).plus(640);
    const minimum = new Big('1490');
    const amount = candidate.gt(minimum) ? candidate : minimum;
    const yesterday = addDays(this.today, -1);
    const day = yesterday < monthStart ? monthStart : yesterday;
    this.withdrawal(this.at(day, 19, 30), amount, tx('Vstupenky na koncert', 'Concert tickets'), this.checking, this.concertHall, {
      category: DemoSeed.CAT_ENTERTAINMENT,
      budget: this.budgetFun,
    });
  }

  // -----------------------------------------------------------------------------------------------------------------

  private split(date: DateTime, amount: Big, description: string, from: DemoAccount, to: DemoAccount, o: Options): SplitDraft {
    return {
      date,
      amount,
      description,
      sourceId: from.id,
      destinationId: to.id,
      categoryName: o.category ?? null,
      budgetId: o.budget?.id ?? null,
      tags: o.tags ?? [],
      notes: o.notes ?? null,
      subscriptionId: o.subscription?.id ?? null,
      foreignAmount: o.foreignAmount ?? null,
      foreignCurrencyCode: o.foreignAmount ? to.currency.code : null,
    };
  }

  private withdrawal(date: DateTime, amount: Big, description: string, from: DemoAccount, to: DemoAccount, o: Options): void {
    this.add({ type: 'WITHDRAWAL', splits: [this.split(date, amount, description, from, to, o)] });
  }

  private deposit(date: DateTime, amount: Big, description: string, from: DemoAccount, to: DemoAccount, category: string | null, o: Options = {}): void {
    this.add({ type: 'DEPOSIT', splits: [this.split(date, amount, description, from, to, { ...o, category, budget: null, subscription: null })] });
  }

  private transfer(date: DateTime, amount: Big, description: string, from: DemoAccount, to: DemoAccount, o: Options = {}): void {
    this.add({ type: 'TRANSFER', splits: [this.split(date, amount, description, from, to, { tags: o.tags, foreignAmount: o.foreignAmount })] });
  }

  private add(draft: TransactionDraft): void {
    this.drafts.push(draft);
    if (draft.type !== 'WITHDRAWAL') return;
    for (const split of draft.splits) {
      if (split.sourceId === this.card.id) {
        const month = yearMonthOf(dateOf(split.date));
        this.cardSpent.set(month, (this.cardSpent.get(month) ?? new Big(0)).plus(money(split.amount)));
      }
    }
  }

  private asset(name: string, role: string, order: number, currency: Currency, groupId: string | null): DemoAccount {
    return this.ledger.addAccount({ name, type: 'ASSET', currency, role, openingBalance: this.opening(name), order, groupId });
  }

  private expense(name: string, currency: Currency = DemoCurrencies.CZK): DemoAccount {
    return this.ledger.addAccount({ name, type: 'EXPENSE', currency });
  }

  private opening(name: string): Big {
    return DemoSeed.OPENING_BALANCES.get(name)!;
  }

  /** Salary day of the month of [day]: the 5th, or the Friday before when it falls on a weekend. */
  private salaryDate(day: LocalDate): LocalDate {
    const fifth = localDate(parts(day).year, parts(day).month, 5);
    const dow = dayOfWeek(fifth);
    return dow === SATURDAY ? addDays(fifth, -1) : dow === SUNDAY ? addDays(fifth, -2) : fifth;
  }

  private chance(probability: number): boolean {
    return this.random.nextDouble() < probability;
  }

  /** A price in whole crowns, sometimes ending in ,90. */
  private price(min: number, max: number): Big {
    const crowns = min + this.random.nextInt(max - min + 1);
    return this.random.nextInt(100) < 35 ? new Big(crowns * 100 - 10).div(100) : new Big(crowns);
  }

  private at(day: LocalDate, hour: number, minute: number): DateTime {
    return makeDateTime(day, hour, minute);
  }

  /** A random time between [fromHour] (inclusive) and [toHour] (exclusive). */
  private time(day: LocalDate, fromHour: number, toHour: number): DateTime {
    const hour = fromHour + this.random.nextInt(toHour - fromHour);
    const minute = this.random.nextInt(60);
    return this.at(day, hour, minute);
  }
}
