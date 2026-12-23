import { Controller, Get, NotFoundException, Param, Query } from '@nestjs/common';
import { AppConfig } from '../config/app-config.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { FlowService } from './flow.service.js';

/** Table name -> newest-first ordering. Only these tables can be read. */
const TABLES: Record<string, string> = {
  orders: 'created_at DESC',
  trades: 'opened_at DESC',
  chain_events: 'block_number DESC, log_index DESC',
  price_ticks: 'id DESC',
  indexer_state: 'chain_id',
};

/**
 * Developer-only endpoints to watch the data flow and the database.
 * Enabled only when DEV_EXPLORER=true and never in production.
 */
@Controller('dev')
export class DevController {
  constructor(
    private readonly cfg: AppConfig,
    private readonly prisma: PrismaService,
    private readonly flow: FlowService,
  ) {}

  private guard() {
    if (!this.cfg.get('DEV_EXPLORER') || this.cfg.get('NODE_ENV') === 'production') throw new NotFoundException();
  }

  @Get('flow')
  flowEvents(@Query('orderId') orderId?: string) {
    this.guard();
    return this.flow.recent(orderId);
  }

  @Get('tables')
  async tables() {
    this.guard();
    return Promise.all(
      Object.keys(TABLES).map(async (name) => {
        const [r] = await this.prisma.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM "${name}"`);
        return { name, rows: Number(r.n) };
      }),
    );
  }

  @Get('tables/:name')
  async rows(@Param('name') name: string, @Query('limit') limit = '50') {
    this.guard();
    const order = TABLES[name];
    if (!order) throw new NotFoundException('Unknown table');
    const take = Math.min(Math.max(Number(limit) || 50, 1), 500);
    const cols = await this.prisma.$queryRaw<{ column_name: string; data_type: string }[]>`
      SELECT column_name, data_type FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = ${name} ORDER BY ordinal_position`;
    // every column as text so 78-digit numerics stay exact in JSON
    const select = cols.map((c) => `"${c.column_name}"::text AS "${c.column_name}"`).join(', ');
    const rows = await this.prisma.$queryRawUnsafe<Record<string, string | null>[]>(
      `SELECT ${select} FROM "${name}" ORDER BY ${order} LIMIT ${take}`,
    );
    return { name, columns: cols.map((c) => ({ name: c.column_name, type: c.data_type })), rows };
  }
}
