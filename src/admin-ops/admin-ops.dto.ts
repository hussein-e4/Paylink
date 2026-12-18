export class CreateBillerDto {
  code!: string;
  name!: string;
  category?: string;
  active?: boolean;
}

export class UpdateSettingDto {
  key!: string;
  value!: string;
}
