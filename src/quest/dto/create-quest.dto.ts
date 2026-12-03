import {
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

export const QUEST_GOAL_TYPES = ['bet', 'win', 'deposit', 'login'] as const;
export type QuestGoalType = (typeof QUEST_GOAL_TYPES)[number];

export class CreateQuestDto {
  @IsString()
  @MinLength(3)
  @MaxLength(120)
  title!: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  description?: string;

  @IsIn(QUEST_GOAL_TYPES)
  goalType!: QuestGoalType;

  /** MMK for bet/win/deposit · days for login */
  @IsString()
  @Matches(/^\d+(\.\d{1,2})?$/, {
    message: 'targetValue must be a positive number (max 2 decimals)',
  })
  targetValue!: string;

  /** Reward in MMK (converted to USD bonus at create/claim rate) */
  @IsString()
  @Matches(/^\d+(\.\d{1,2})?$/, {
    message: 'rewardMmk must be a positive number (max 2 decimals)',
  })
  rewardMmk!: string;
}
