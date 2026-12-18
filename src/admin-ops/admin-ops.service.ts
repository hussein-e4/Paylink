import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Pool } from 'pg';
import { CreateBillerDto, UpdateSettingDto } from './admin-ops.dto';

@Injectable()
export class AdminOpsService {
  private readonly pool: Pool;
  private readonly settingsCache = new Map<string, string>();

  constructor() {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error('DATABASE_URL is required');
    }
    this.pool = new Pool({ connectionString });
  }

  async createBiller(dto: CreateBillerDto) {
    if (!dto.code || !dto.name) {
      throw new BadRequestException('code and name are required');
    }
    const active = dto.active ?? true;
    const category = dto.category ?? 'utility';

    const res = await this.pool.query(
      `INSERT INTO billers (code, name, category, is_active)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (code) DO UPDATE
         SET name = EXCLUDED.name,
             category = EXCLUDED.category,
             is_active = EXCLUDED.is_active
       RETURNING id, code, name, category, is_active`,
      [dto.code.trim().toLowerCase(), dto.name.trim(), category, active],
    );
    return res.rows[0];
  }

  async toggleBiller(code: string, active: boolean) {
    const res = await this.pool.query(
      `UPDATE billers
       SET is_active = $2
       WHERE code = $1
       RETURNING id, code, name, is_active`,
      [code.trim().toLowerCase(), active],
    );
    if (res.rowCount === 0) {
      throw new NotFoundException('Biller not found');
    }
    return res.rows[0];
  }

  async listSettings() {
    return Object.fromEntries(this.settingsCache.entries());
  }

  async updateSetting(dto: UpdateSettingDto) {
    if (!dto.key) {
      throw new BadRequestException('key is required');
    }
    this.settingsCache.set(dto.key, String(dto.value));
    process.env[dto.key] = String(dto.value);
    return { key: dto.key, value: String(dto.value), appliedWithoutRestart: true };
  }
}
