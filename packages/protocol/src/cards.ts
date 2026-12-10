import { z } from 'zod';

export const CardToneSchema = z.enum(['neutral', 'info', 'success', 'warning', 'danger']);
export type CardTone = z.infer<typeof CardToneSchema>;

export const CardActionSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  style: z.enum(['primary', 'secondary', 'danger']).default('secondary'),
  confirmText: z.string().optional(),
  pluginId: z.string().min(1),
  action: z.string().min(1),
  payload: z.record(z.unknown()).default({}),
  disabled: z.boolean().optional(),
});
export type CardAction = z.infer<typeof CardActionSchema>;

export const CardBlockSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('text'),
    content: z.string(),
    muted: z.boolean().optional(),
  }),
  z.object({
    type: z.literal('fields'),
    items: z.array(
      z.object({
        label: z.string(),
        value: z.string(),
      })
    ),
  }),
  z.object({
    type: z.literal('divider'),
  }),
  z.object({
    type: z.literal('status'),
    label: z.string(),
    tone: CardToneSchema.default('info'),
  }),
  z.object({
    type: z.literal('actions'),
    actions: z.array(CardActionSchema),
  }),
]);
export type CardBlock = z.infer<typeof CardBlockSchema>;

export const InteractiveCardSchema = z.object({
  schemaVersion: z.literal('a2ui/v1').default('a2ui/v1'),
  cardId: z.string().min(1),
  sourcePluginId: z.string().min(1),
  header: z.object({
    title: z.string().min(1),
    subtitle: z.string().optional(),
    badge: z.string().optional(),
    tone: CardToneSchema.default('info'),
  }),
  blocks: z.array(CardBlockSchema),
});

export type InteractiveCard = z.infer<typeof InteractiveCardSchema>;
