# Requirements Document

## Introduction

PickMyHandle drives a Playwright browser session (the Sandbox) for each pipeline node and streams it to the web UI through the Sandbox_View, where the user can click and type. Three problems exist today:

1. For the Gmail email node, the Agent often opens the "Create account" flow even when the user already has a Gmail mailbox. The Agent only opens the sign-in page when `emailLogin` credentials were entered in Preparation, or when the user asks for sign-in in chat. A user who supplied an existing email address (`existingEmail`) without credentials is still sent to account creation.
2. When the Agent lands on the wrong page, the user cannot reliably steer the browser themselves to a different page or action.
3. The Sandbox_View has no browser navigation controls (back, forward, reload, address entry), so a user who takes over cannot navigate as in a normal browser.

This feature makes the Agent choose sign-in versus account creation from the known user context, guarantees the user full manual control of the visible browser at any time, and adds browser navigation controls to the Sandbox_View.

## Glossary

- **Agent**: The apps/agent Node process that runs the pipeline and drives Playwright sessions.
- **Orchestrator**: The Agent component that runs pipeline nodes sequentially and selects each node's goal and start URL.
- **Pipeline_Node**: One unit of work in the pipeline, either the email node or a service node.
- **Email_Node**: The Pipeline_Node that creates or signs in to the user's email account (Gmail, Outlook, Proton, and similar providers).
- **Sandbox**: The Playwright browser session the Agent uses for one Pipeline_Node.
- **Sandbox_View**: The web UI component (apps/web) that shows the Sandbox through a screencast and forwards user input to it.
- **Navigation_Bar**: The set of browser controls shown in the Sandbox_View, containing the Back_Button, Forward_Button, Reload_Button, and Address_Field.
- **Back_Button**: Navigation_Bar control that moves the Sandbox to the previous history entry.
- **Forward_Button**: Navigation_Bar control that moves the Sandbox to the next history entry.
- **Reload_Button**: Navigation_Bar control that reloads the current page of the Sandbox.
- **Address_Field**: Navigation_Bar text field that shows the current Sandbox URL and accepts a URL to open.
- **Goal**: The Orchestrator's objective for a Pipeline_Node, either `login` (sign in to an existing account) or `signup` (create a new account).
- **Existing_Account_Signal**: Any of the following in the Preparation configuration: `emailLogin` credentials, or a non-empty `existingEmail` address belonging to the selected email provider.
- **Manual_Control**: The state in which the user's input in the Sandbox_View is applied to the Sandbox and the Agent issues no actions to the Sandbox.
- **Preparation**: The web UI page where the user enters the handle, email provider, and optional existing email details.

## Requirements

### Requirement 1: Choose sign-in for an existing email account

**User Story:** As a user with an existing Gmail mailbox, I want the Agent to sign in instead of creating an account, so that my existing mailbox is used.

#### Acceptance Criteria

1. WHEN the Orchestrator starts the Email_Node and an Existing_Account_Signal is present, THE Orchestrator SHALL set the Goal of the Email_Node to `login` before the Agent performs its first browser action for that node.
2. WHEN the Goal of the Email_Node is `login`, THE Orchestrator SHALL open the sign-in URL of the selected email provider in the Sandbox.
3. WHERE the selected email provider is Gmail and the Goal is `login`, THE Orchestrator SHALL open `https://accounts.google.com/signin/v2/identifier?service=mail`.
4. WHEN `existingEmail` is present and `emailLogin` is absent, THE Orchestrator SHALL pass `existingEmail` to the Agent as the account identifier to enter on the sign-in page.
5. WHEN `existingEmail` and `emailLogin` are both present, THE Orchestrator SHALL pass `emailLogin` to the Agent as the account identifier to enter on the sign-in page.
6. WHEN no Existing_Account_Signal is present, THE Orchestrator SHALL set the Goal of the Email_Node to `signup`.
7. WHEN the user asks in chat to sign in, THE Orchestrator SHALL set the Goal of the affected Pipeline_Node to `login`, replacing a previously selected `signup` Goal, and SHALL keep all other Pipeline_Node Goals unchanged.
8. IF the sign-in URL of the selected email provider cannot be opened in the Sandbox within 30 seconds, THEN THE Orchestrator SHALL mark the Email_Node as failed, report an error indicating the sign-in page was unreachable, and retain the Goal `login` and the existing input values unchanged.
9. IF the Goal of the Email_Node is `login` and neither `existingEmail` nor `emailLogin` is present, THEN THE Orchestrator SHALL not open the sign-in URL, SHALL report an error indicating that no account identifier is available, and SHALL leave the Email_Node in its prior state.

### Requirement 2: Correct a wrong sign-in or sign-up page

**User Story:** As a user, I want the Agent to recover when it lands on the opposite flow from its Goal, so that I do not have to fix it every time.

#### Acceptance Criteria

1. WHILE the Goal of a Pipeline_Node is `login`, WHEN the Sandbox page is an account-creation page of the provider, THE Agent SHALL navigate to the provider's sign-in URL within 30 seconds of detecting the account-creation page, and SHALL count the navigation as one correction attempt.
2. WHILE the Goal of a Pipeline_Node is `login`, THE Agent SHALL NOT activate a "Create account" control on a provider page, where a "Create account" control is any link or button whose visible label or accessible name indicates account creation (for example "Sign up", "Create account", "Register", or "Join").
3. IF the Agent has not reached a sign-in page of the provider after 2 correction attempts, THEN THE Orchestrator SHALL pause the Pipeline_Node, SHALL display to the user a message indicating that manual action is needed and naming the provider, and SHALL preserve the Pipeline_Node's existing state and Sandbox session so the user can resume it.
4. WHEN a sign-in attempt on a provider page fails because the provider reports that the account does not exist, THE Orchestrator SHALL pause the Pipeline_Node, SHALL ask the user whether to create a new account, and SHALL NOT create an account unless the user answers yes.
5. IF the user answers no to the new-account question, or does not answer within 10 minutes, THEN THE Orchestrator SHALL keep the Pipeline_Node paused and SHALL NOT create an account.

### Requirement 3: Full manual control of the Sandbox

**User Story:** As a user, I want to go anywhere and do anything in the visible browser even when the Agent chose the wrong page, so that I am never blocked by the Agent's choice.

#### Acceptance Criteria

1. WHILE a Sandbox_View is open for a Pipeline_Node, THE Sandbox_View SHALL forward the user's mouse, keyboard, and scroll input to the Sandbox of that Pipeline_Node within 200 ms of each input event.
2. WHEN the user takes over a Pipeline_Node, THE Orchestrator SHALL enter Manual_Control for that Pipeline_Node and SHALL stop any Agent action to the Sandbox within 1 second of the takeover.
3. WHILE a Pipeline_Node is in Manual_Control, THE Agent SHALL issue no navigation, click, typing, or scroll actions to the Sandbox of that Pipeline_Node, and SHALL NOT redirect the Sandbox to a URL chosen by the Agent.
4. WHEN the user navigates the Sandbox to any HTTP or HTTPS URL during Manual_Control, THE Sandbox SHALL begin loading that URL within 1 second, and SHALL NOT be redirected by the Agent or Orchestrator to a different URL other than by redirects issued by the target site itself.
5. IF the user navigates the Sandbox during Manual_Control to a URL that fails to load (unreachable host, DNS failure, or load longer than 30 seconds), THEN THE Sandbox_View SHALL show an error indication that the page failed to load, THE Pipeline_Node SHALL remain in Manual_Control, and THE Sandbox SHALL accept further user navigation.
6. WHEN the user chooses to hand control back to the Agent, THE Orchestrator SHALL end Manual_Control for that Pipeline_Node and SHALL resume the Pipeline_Node from the Sandbox page that is current at the moment of hand-back, with the Goal unchanged from its value at takeover.
7. WHEN Manual_Control ends and the current Sandbox page does not match the Goal, THE Agent SHALL evaluate the current page, and SHALL issue no navigation, click, or typing action to the Sandbox until that evaluation has completed.
8. IF the Sandbox is unavailable (closed or crashed) WHILE the user attempts to take over or hand back a Pipeline_Node, THEN THE Orchestrator SHALL keep the Pipeline_Node in its previous control state and THE Sandbox_View SHALL show an error indication that the Sandbox is unavailable.

### Requirement 4: Navigation controls in the Sandbox_View

**User Story:** As a user who has taken over the browser, I want back, forward, reload, and address controls, so that I can navigate like in a normal browser.

#### Acceptance Criteria

1. THE Sandbox_View SHALL display the Navigation_Bar above the screencast, containing the Back_Button, Forward_Button, Reload_Button, and Address_Field.
2. WHEN the user activates the Back_Button while a previous history entry exists, THE Sandbox SHALL navigate to the previous history entry.
3. WHEN the user activates the Forward_Button while a next history entry exists, THE Sandbox SHALL navigate to the next history entry.
4. WHEN the user activates the Reload_Button, THE Sandbox SHALL reload the current page and keep the current history position unchanged.
5. WHEN the user submits a valid HTTP or HTTPS URL of at most 2048 characters in the Address_Field, THE Sandbox SHALL navigate to that URL.
6. WHEN the user submits text in the Address_Field that has no URL scheme, THE Sandbox_View SHALL prefix the text with `https://` before sending the navigation request.
7. IF the user submits an Address_Field value that is empty, longer than 2048 characters, or not a valid HTTP or HTTPS URL after normalization, THEN THE Sandbox_View SHALL show an error message indicating the URL is invalid, SHALL NOT send a navigation request, SHALL keep the current page loaded, and SHALL keep the submitted text in the Address_Field.
8. IF a navigation requested through the Back_Button, Forward_Button, Reload_Button, or Address_Field fails to complete within 30 seconds or fails to load, THEN THE Sandbox_View SHALL show an error message indicating navigation failed and SHALL keep the Navigation_Bar usable.
9. WHEN the Sandbox page URL changes, THE Address_Field SHALL show the new URL within 500 ms, unless the user is editing the Address_Field.
10. WHILE the Sandbox has no previous history entry, THE Sandbox_View SHALL show the Back_Button as disabled.
11. WHILE the Sandbox has no next history entry, THE Sandbox_View SHALL show the Forward_Button as disabled.
12. WHEN the user presses Alt+Left or Alt+Right inside the Sandbox_View, THE Sandbox SHALL navigate back or forward respectively, and SHALL take no action if no previous or next history entry exists.
13. WHEN the user presses Ctrl+L or Cmd+L inside the Sandbox_View, THE Sandbox_View SHALL focus the Address_Field and select its entire text.

### Requirement 5: Navigation protocol between UI and Agent

**User Story:** As a developer, I want a typed navigation message contract, so that the UI and the Agent exchange navigation commands and state consistently.

#### Acceptance Criteria

1. THE Core package SHALL define a typed navigation command with the actions `back`, `forward`, `reload`, and `goto`, where the `goto` action carries exactly one URL of 1 to 2048 characters and the other actions carry no URL.
2. THE Core package SHALL define a typed navigation state message containing the Sandbox service identifier, the current URL (1 to 2048 characters), a `canGoBack` boolean flag, a `canGoForward` boolean flag, and a boolean `loading` flag.
3. WHEN the Agent receives a navigation command for a service with an open Sandbox_View, THE Agent SHALL apply the command to the Sandbox of that service and send an updated navigation state message to the Sandbox_View within 2 seconds of the command being applied.
4. IF the Agent receives a navigation command for a service with no open Sandbox, THEN THE Agent SHALL reply with an error message naming the service, and THE Agent SHALL leave all existing Sandboxes unchanged.
5. IF a `goto` command carries a URL whose scheme is not `http` or `https` (compared case-insensitively), or a URL that is empty, longer than 2048 characters, or cannot be parsed as an absolute URL, THEN THE Agent SHALL reject the command without navigating, reply with an error message indicating the URL is invalid, and keep the Sandbox at its current URL.
6. IF the Agent receives a `back` command while `canGoBack` is false, or a `forward` command while `canGoForward` is false, THEN THE Agent SHALL reply with an error message indicating no history entry is available, and keep the Sandbox at its current URL.
7. WHEN the history position, URL, or loading state of the Sandbox changes, THE Agent SHALL send an updated navigation state message to the Sandbox_View within 1 second of the change.
8. FOR ALL valid navigation commands, serializing then parsing the command SHALL produce an equivalent command (round-trip property).
9. FOR ALL valid navigation state messages, serializing then parsing the message SHALL produce an equivalent message (round-trip property).

### Requirement 6: Preserve existing behavior

**User Story:** As a user, I want existing pause, resume, and live-view behavior to keep working, so that this change does not break my current workflow.

#### Acceptance Criteria

1. WHEN the user opens a Sandbox_View, THE Sandbox_View SHALL display the first screencast frame within 5 seconds and SHALL forward each mouse and keyboard input event to the Sandbox, with results identical to the behavior before this feature.
2. WHEN a navigation command is applied, THE Agent SHALL leave the set of Sandbox session cookies and the contents of local storage and session storage identical to their state immediately before the command, except for changes made by the visited page itself.
3. WHEN the user closes the Sandbox_View, THE Agent SHALL send no further navigation state messages for that service within 1 second of the close, and SHALL continue sending them for any other service whose Sandbox_View remains open.
4. WHEN the user pauses or resumes a service, THE Agent SHALL pause or resume the Sandbox with the same resulting state, and the same user-visible state indication, as before this feature, with and without a Sandbox_View open.
5. IF a navigation command fails, THEN THE Agent SHALL keep the Sandbox session cookies and storage unchanged, keep the Sandbox_View open and streaming, and report an error indicating the navigation failure to the user.
