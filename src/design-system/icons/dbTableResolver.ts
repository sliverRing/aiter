import type { FileIconTone } from './fileTypeResolver';

export const DB_TABLE_ICON_KINDS = [
  'view',
  'relation',
  'auth',
  'user',
  'org',
  'alarm',
  'iot_device',
  'vehicle',
  'location',
  'project',
  'finance',
  'commerce',
  'schedule',
  'message',
  'content',
  'media',
  'log_event',
  'analytics',
  'config',
  'tag_category',
  'ai_vector',
  'migration_sys',
  'archive_partition',
  'table',
] as const;

export type DbTableIconKind = (typeof DB_TABLE_ICON_KINDS)[number];

export const DB_TABLE_ICON_TONES: Record<DbTableIconKind, FileIconTone> = {
  view: 'cyan',
  relation: 'purple',
  auth: 'amber',
  user: 'blue',
  org: 'purple',
  alarm: 'red',
  iot_device: 'cyan',
  vehicle: 'orange',
  location: 'green',
  project: 'blue',
  finance: 'amber',
  commerce: 'orange',
  schedule: 'cyan',
  message: 'pink',
  content: 'blue',
  media: 'purple',
  log_event: 'slate',
  analytics: 'green',
  config: 'slate',
  tag_category: 'amber',
  ai_vector: 'purple',
  migration_sys: 'muted',
  archive_partition: 'muted',
  table: 'slate',
};

const RELATION_TAIL_TOKENS = new Set([
  'rel',
  'relation',
  'relations',
  'mapping',
  'mappings',
  'bind',
  'binding',
  'bindings',
  'xref',
  'pivot',
  'link',
  'links',
  'assoc',
  'junction',
  'bridge',
]);

const JOINABLE_ENTITY_TOKENS = new Set([
  'user',
  'users',
  'person',
  'personnel',
  'member',
  'role',
  'roles',
  'menu',
  'menus',
  'project',
  'projects',
  'team',
  'teams',
  'dept',
  'department',
  'org',
  'enterprise',
  'company',
  'group',
  'groups',
  'tag',
  'tags',
  'post',
  'posts',
  'article',
  'product',
  'products',
  'category',
  'device',
  'devices',
  'course',
  'student',
  'teacher',
]);

const GENERIC_PREFIX_TOKENS = new Set([
  't',
  'tb',
  'tbl',
  'sys',
  'biz',
  'app',
  'ods',
  'dwd',
  'dws',
  'ads',
  'dim',
  'fact',
]);

const GENERIC_WRAPPER_SUFFIXES = new Set([
  'record',
  'records',
  'info',
  'detail',
  'details',
  'item',
  'items',
  'list',
  'data',
  'ext',
  'meta',
  'current',
  'main',
  'base',
  'master',
  'snap',
  'snapshot',
  'snapshots',
  'state',
  'status',
]);

const DOMAIN_RULES: ReadonlyArray<{ kind: DbTableIconKind; pattern: RegExp }> = [
  {
    kind: 'auth',
    pattern:
      /^(?:auth|authn|authz|perm|perms|permission|permissions|privilege|privileges|acl|rbac|role|roles|oauth|sso|jwt|token|tokens|session|sessions|credential|credentials|secret|secrets|apikey|api_key|passkey|mfa|totp|otp|captcha|login|signin|grant|grants|scope|scopes|whitelist)$/,
  },
  {
    kind: 'alarm',
    pattern:
      /^(?:alarm|alarms|alert|alerts|warn|warning|warnings|hazard|hazards|danger|incident|incidents|accident|emergency|sos|risk|risks|violation|violations|safety|fault|faults|anomaly|breach|blacklist|ban|banned|penalty|emergency_plan)$/,
  },
  {
    kind: 'message',
    pattern:
      /^(?:notice|notices|notification|notifications|notify|message|messages|msg|sms|email|emails|mail|inbox|chat|chats|conversation|conversations|dialog|im|comment|comments|reply|replies|feedback|announcement|bulletin|broadcast|voice_message|webhook|webhooks|callback|callbacks|push|invite|invitation|invitations)$/,
  },
  {
    kind: 'schedule',
    pattern:
      /^(?:attendance|checkin|check_in|clockin|clock_in|sign_in|punch|shift|shifts|duty|rota|schedule|schedules|calendar|booking|bookings|appointment|appointments|reservation|reservations|cron|timer|timesheet|leave|holiday|overtime|plan_schedule)$/,
  },
  {
    kind: 'finance',
    pattern:
      /^(?:payment|payments|pay|bill|bills|billing|invoice|invoices|wallet|wallets|balance|balances|ledger|tx|transaction|transactions|transfer|transfers|refund|refunds|payout|withdraw|withdrawal|deposit|settlement|salary|payroll|wage|tax|fee|fees|price|pricing|currency|coin|coins|credit|credits|coupon|coupons|voucher|budget|budgets|expense|expenses|reimbursement|cost|costs|commission|loan|loans|fund|funds|subscription|subscriptions|quote|quotation)$/,
  },
  {
    kind: 'commerce',
    pattern:
      /^(?:order|orders|cart|carts|basket|product|products|goods|merchandise|sku|spu|catalog|inventory|stock|stocks|warehouse|wms|purchase|procurement|shop|shops|store|stores|mall|material|materials|bom|supply|aftersale|warranty|deal|deals)$/,
  },
  {
    kind: 'ai_vector',
    pattern:
      /^(?:ai|llm|prompt|prompts|agent|agents|assistant|bot|bots|embedding|embeddings|vector|vectors|rag|chunk|chunks|kb|dataset|datasets|finetune|eval|evals|model|models|inference)$/,
  },
  {
    kind: 'iot_device',
    pattern:
      /^(?:device|devices|sensor|sensors|camera|cameras|ipc|nvr|radar|lidar|beacon|beacons|uwb|rfid|card|cards|tag_card|reader|gate|gates|turnstile|barrier|equipment|machine|hardware|firmware|plc|meter|drone|robot|probe|terminal|server|servers|host|hosts|node|nodes|cluster|clusters|pod|pods|container|containers|gateway|gateways|instance|instances)$/,
  },
  {
    kind: 'vehicle',
    pattern:
      /^(?:vehicle|vehicles|car|cars|truck|trucks|bus|fleet|plate|shipment|shipments|shipping|delivery|deliveries|freight|parcel|courier|waybill|logistics|transport|transit|vessel|flight|train|dispatch)$/,
  },
  {
    kind: 'location',
    pattern:
      /^(?:location|locations|loc|track|tracks|trajectory|gps|gis|geo|geofence|fence|map|maps|coord|coords|point|points|workpoint|workpoints|area|areas|zone|zones|region|regions|district|city|cities|country|province|address|addresses|addr|site|sites|building|floor|room|rooms|tunnel|tunnels|lane|route|routes|waypoint|station|stations|park|campus|warehouse_zone)$/,
  },
  {
    kind: 'content',
    pattern:
      /^(?:article|articles|post|posts|blog|news|page|pages|doc|docs|document|documents|wiki|note|notes|cms|training|course|courses|lesson|lessons|lecture|chapter|exam|exams|quiz|question|questions|paper|survey|form|forms|template|templates|contract|contracts|agreement|manual|guide|policy|banner|banners|content|certificate|certificates|license|licenses|homework|assignment|prescription|diagnosis|recipe)$/,
  },
  {
    kind: 'media',
    pattern:
      /^(?:file|files|attachment|attachments|upload|uploads|asset|assets|media|image|images|img|photo|photos|picture|avatar|avatars|video|videos|stream|recording|recordings|audio|voice|sound|music|bucket|blob|album|gallery)$/,
  },
  {
    kind: 'analytics',
    pattern:
      /^(?:stat|stats|statistics|metric|metrics|kpi|report|reports|summary|agg|daily|hourly|monthly|yearly|counter|counters|trend|funnel|leaderboard|ranking|score|scores|rating|ratings|quota|usage|telemetry|benchmark|insight)$/,
  },
  {
    kind: 'config',
    pattern:
      /^(?:setting|settings|config|configs|configuration|cfg|pref|preference|preferences|option|options|param|params|parameter|feature_flag|switch|dict|dictionary|enum|enums|lookup|rule|rules|strategy|menu|menus|nav|domain|domains|dns|endpoint|endpoints)$/,
  },
  {
    kind: 'tag_category',
    pattern:
      /^(?:tag|tags|label|labels|category|categories|cat|classify|classification|taxonomy|topic|topics|channel|channels|brand|brands|series|badge|badges|favorite|favorites|fav|bookmark|bookmarks|like|likes|star|stars|tier|level|vip)$/,
  },
  {
    kind: 'project',
    pattern:
      /^(?:project|projects|proj|workspace|workspaces|task|tasks|subtask|todo|issue|issues|ticket|tickets|workorder|sprint|sprints|milestone|epic|board|kanban|bug|bugs|demand|requirement|workflow|workflows|approval|approvals|process|pipeline|pipelines|deploy|deployment|release|releases)$/,
  },
  {
    kind: 'org',
    pattern:
      /^(?:team|teams|dept|department|departments|org|organization|organizations|company|companies|enterprise|enterprises|corp|tenant|tenants|merchant|merchants|vendor|vendors|supplier|suppliers|partner|partners|agency|group|groups|branch|branches|school|schools|college|hospital|hospitals|clinic|institute|class|classes)$/,
  },
  {
    kind: 'user',
    pattern:
      /^(?:user|users|account|accounts|member|members|person|persons|personnel|staff|employee|employees|emp|profile|profiles|customer|customers|client|clients|visitor|visitors|guest|guests|author|owner|candidate|roster|operator|operators|admin|admins|driver|drivers|worker|workers|subject|student|students|teacher|teachers|doctor|doctors|patient|patients|lead|leads|contact|contacts|follower|followers|subscriber)$/,
  },
];

export function resolveDbTableIconKind(tableName: string, isView = false): DbTableIconKind {
  const raw = tableName.trim();
  if (!raw) return 'table';
  if (isView || /^(?:v|vw)_|(?:_view|_vw)$/i.test(raw)) return 'view';

  const normalized = raw
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');

  if (
    /(?:^|_)(?:schema_migrations|prisma_migrations|flyway|alembic|liquibase|databasechangelog|seaql_migrations|diesel_schema|knex_migrations|migration|migrations|delayed_jobs|job_queue|outbox_queue|shedlock|distributed_lock)(?:_|$)/.test(
      normalized,
    )
  ) {
    return 'migration_sys';
  }

  if (/_(?:bak|backup|archive|archived|old|tmp|temp|trash|deleted)(?:_\d+)?$/.test(normalized)) {
    return 'archive_partition';
  }

  let tokens = normalized.split(/[^a-z0-9]+/).filter(Boolean);
  while (
    tokens.length > 1 &&
    /^(?:\d+|p\d+|v\d+|default|shard\d*|part\d*)$/.test(tokens[tokens.length - 1] ?? '')
  ) {
    tokens.pop();
  }
  if (tokens.length > 1 && GENERIC_PREFIX_TOKENS.has(tokens[0] ?? '')) {
    tokens = tokens.slice(1);
  }

  const lastTok = tokens[tokens.length - 1] ?? '';
  if (
    tokens.length >= 2 &&
    (RELATION_TAIL_TOKENS.has(lastTok) ||
      (lastTok === 'map' &&
        tokens.length >= 3 &&
        JOINABLE_ENTITY_TOKENS.has(tokens[tokens.length - 2] ?? '')))
  ) {
    return 'relation';
  }

  // Strip a non-semantic 2-3 char vendor prefix (like dj_, wp_, Mall) for pure 2-entity join check
  const entityCheckTokens =
    tokens.length === 3 &&
    (tokens[0]?.length ?? 0) <= 3 &&
    !JOINABLE_ENTITY_TOKENS.has(tokens[0] ?? '')
      ? tokens.slice(1)
      : tokens;
  if (
    entityCheckTokens.length === 2 &&
    entityCheckTokens[0] !== entityCheckTokens[1] &&
    JOINABLE_ENTITY_TOKENS.has(entityCheckTokens[0] ?? '') &&
    JOINABLE_ENTITY_TOKENS.has(entityCheckTokens[1] ?? '')
  ) {
    return 'relation';
  }

  if (
    /^(?:log|logs|audit|oplog|event|events|history|hist|changelog|trail|activity|timeline|journal|outbox)$/.test(
      lastTok,
    ) ||
    tokens.includes('audit') ||
    tokens.includes('oplog')
  ) {
    return 'log_event';
  }

  const coreTokens = [...tokens];
  while (
    coreTokens.length > 1 &&
    GENERIC_WRAPPER_SUFFIXES.has(coreTokens[coreTokens.length - 1] ?? '')
  ) {
    coreTokens.pop();
  }

  const tailPair =
    coreTokens.length >= 2
      ? `${coreTokens[coreTokens.length - 2]}_${coreTokens[coreTokens.length - 1]}`
      : '';

  // Evaluate from tail token backwards so specific trailing nouns (e.g. *_permission, *_message) win
  for (let i = coreTokens.length - 1; i >= 0; i--) {
    const tok = coreTokens[i] ?? '';
    const pair = i > 0 ? `${coreTokens[i - 1]}_${tok}` : '';
    for (const rule of DOMAIN_RULES) {
      if (
        (pair && rule.pattern.test(pair)) ||
        (tailPair && i === coreTokens.length - 1 && rule.pattern.test(tailPair)) ||
        rule.pattern.test(tok)
      ) {
        return rule.kind;
      }
    }
  }

  return 'table';
}
