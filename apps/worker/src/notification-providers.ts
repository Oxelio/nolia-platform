import { NodemailerNotificationDeliveryAdapter } from "@architecture/notifications-delivery-nodemailer";
import { SlackWebhookNotificationDeliveryAdapter } from "@architecture/notifications-delivery-slack-webhook";
import { SmsWebhookNotificationDeliveryAdapter } from "@architecture/notifications-delivery-sms-webhook";

import type { WorkerConfig } from "./config.js";

export function notificationProviders(config: WorkerConfig) {
  const { smtp, slack, sms } = config;
  return [
    new NodemailerNotificationDeliveryAdapter(
      smtp.host,
      smtp.port,
      smtp.user,
      smtp.password,
      smtp.from,
    ),
    ...(slack ? [new SlackWebhookNotificationDeliveryAdapter(slack)] : []),
    ...(sms ? [new SmsWebhookNotificationDeliveryAdapter(sms)] : []),
  ];
}
