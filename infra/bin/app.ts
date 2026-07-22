#!/usr/bin/env node
import * as cdk from "aws-cdk-lib";
import { NotificationsStack } from "../lib/notifications-stack.js";

const app = new cdk.App();
new NotificationsStack(app, "SanLorenzoNotifications", {
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    // Data residency for this contract is fixed. Do not inherit a developer's
    // default AWS region silently.
    region: "sa-east-1",
  },
  description: "Plataforma interna y auditable de notificaciones masivas de San Lorenzo",
});
