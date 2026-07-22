import type { APIGatewayProxyEvent } from "aws-lambda";

export interface Actor {
  id: string;
  email: string;
}

export function actorFromEvent(event: APIGatewayProxyEvent): Actor {
  const claims = event.requestContext.authorizer?.claims as Record<string, string> | undefined;
  const id = claims?.sub ?? claims?.username ?? "local-development";
  const email = claims?.email ?? "local@localhost";
  return { id, email };
}
