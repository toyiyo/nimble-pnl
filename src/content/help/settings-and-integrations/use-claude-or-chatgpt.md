---
title: "Use Claude or ChatGPT With Your Restaurant"
category: "settings-and-integrations"
summary: "Connect Claude or ChatGPT to EasyShiftHQ, ask your first question, and stop the access."
audience: ["owner", "manager", "chef"]
order: 150
keywords: ["Claude", "ChatGPT", "AI", "connector", "MCP", "chat", "questions", "KPIs", "orders", "plugin", "disconnect"]
related: ["dashboard-overview", "reports-pnl-recipe-variance-pricing", "subscription-plans"]
---

# Use Claude or ChatGPT With Your Restaurant

You can ask Claude or ChatGPT about your restaurant. The assistant reads your EasyShiftHQ data and answers in plain language. EasyShiftHQ no longer has a chat of its own.

## Before you begin

- **Your role:** owners, managers, chefs and most collaborators can connect. Staff and kiosk users cannot.
- **Your account:** you need your own Claude or ChatGPT account.
- **Your device:** do the setup in a web browser on a computer.

## Open the setup page

1. In the left menu, select **Use Claude or ChatGPT**. It is below **Main**, or below **Settings** if you are a collaborator. Select the name of the group to open it.
2. In part 1, select **Copy** to copy the address.
3. Select the tab **Claude** or **ChatGPT**, and do the steps below.

## Connect Claude

The Free plan of Claude permits one custom connector. On a Team or Enterprise plan, an owner of the Claude account adds the connector first, in **Organization settings**, then **Connectors**. Each person then opens the connectors page and selects **Connect**.

1. Open the [connectors page of Claude](https://claude.ai/customize/connectors) and sign in.
2. Select **Add**. Then select **Custom**, then **Web**. If you see **Add custom connector**, select it.
3. Enter the name EasyShiftHQ and paste the address. Select **Continue**.
4. If Claude shows a choice of sign-in, select **OAuth**. If it asks for an OAuth client, select the automatic registration.
5. Select **Add**. If you then see **Connect**, select it.
6. Sign in to EasyShiftHQ on the page that opens. Then select **Allow**.
7. Start a chat. Select **+**, then **Connectors**, and turn on EasyShiftHQ.

## Connect ChatGPT

Use a web browser. The ChatGPT app on a phone cannot add a connector. OpenAI offers this for ChatGPT Business, Enterprise and Edu. Its help pages do not say if Free, Go, Plus and Pro have it. On a Business plan, only an admin or an owner of the ChatGPT workspace can do these steps.

1. Open the [plugins page of ChatGPT](https://chatgpt.com/plugins) and sign in.
2. Select the plus button, then **Add custom MCP server**. If you do not see it, your plan or your workspace does not permit it.
3. Enter the name EasyShiftHQ. Below **Connection**, paste the address into **Server URL**.
4. For the authentication, select **OAuth**.
5. Read the warning and select **I understand and want to continue**. Then select **Create as a plugin**.
6. When the EasyShiftHQ page opens, sign in and select **Allow**.
7. Install the plugin. Start a new chat, type @ and select EasyShiftHQ.

## Ask your first question

Start with "List my restaurants in EasyShiftHQ." The answer proves that the connection works. Then ask, for example:

- "How many orders did we have last week, and what was the average order?"
- "What was our food cost last month?"
- "Which items are low on stock?"
- "Who works on Saturday?"
- "Show me the profit and loss of last month." (owners and managers)

## What it can see and change

Your role in EasyShiftHQ sets the limits. The sales show only if you can open POS Sales or Profit & Loss in EasyShiftHQ. The setup page shows the lists for your role. The connection covers each of your restaurants, with your role at each one.

EasyShiftHQ tells the assistant to show you a preview and to ask you for a yes before each change. Read the preview before you agree, because the change is real.

When you ask a question, the data for the answer goes to your Claude or ChatGPT account. The privacy terms of Anthropic or OpenAI then apply.

## Disconnect

1. Open **Use Claude or ChatGPT** and go to **How to disconnect**.
2. Select **Revoke** next to the app. Select **Confirm revoke**. The access of the app stops.
3. In Claude, open the connectors page. Open the three-dot menu of EasyShiftHQ and select **Remove**.
4. In ChatGPT, open **Settings**, then **Plugins**, and disconnect EasyShiftHQ.

## Troubleshooting

**I do not see Use Claude or ChatGPT in the menu.**
Your role has no access to the connector, or you are in the My Work view. Ask the owner of the restaurant about your role.

**ChatGPT does not show Add custom MCP server.**
Your ChatGPT plan or workspace does not permit it. Ask the admin of your ChatGPT workspace, or use Claude.

**The EasyShiftHQ page says that the request expired.**
Start the connection again in Claude or ChatGPT.

**The assistant says that I have no permission.**
Your role in EasyShiftHQ does not permit this data or this change.

**The assistant says that sales are hidden.**
Claude and ChatGPT get sales only if your role can open POS Sales or Profit & Loss in EasyShiftHQ. Ask the owner of the restaurant about your role.

**An answer looks wrong.**
Ask the assistant which dates and which restaurant it used. Then compare the number with the page in EasyShiftHQ.
