# iOS App Review Notes

Use the following account from the standard sign-in screen:

- Username: `ios_app_review`
- Password: provided separately in App Store Connect under App Review Information

Accounts are provisioned by the employer or an authorised organisation administrator. Employees cannot register or create an account in this iOS app. The organisation manages account activation, deactivation, password reset, correction, and deletion subject to employment, payroll, tax, and other legal retention requirements. The app handles information supplied through those organisational systems, by employees when they submit, upload, or scan content, through feature-specific device permissions, and through automatic security and diagnostic logs. Employees can contact their organisation administrator or `inquiries@hotbargain.com.au` for a data access, correction, or deletion request.

The privacy policy is available before sign-in from the **Privacy** link and after sign-in from **Settings > Privacy**. The same policy is publicly available at `https://hotbargain.vip/privacy/mobile` without authentication. It explains that authorised service providers must apply equivalent safeguards, that overseas processing is limited to Singapore, and that privacy complaints are acknowledged, investigated, and normally answered in writing within 30 days; unresolved complaints may be escalated to the Office of the Australian Information Commissioner (OAIC).

This iOS production build includes a fully featured offline demo mode for App Review. The demo contains synthetic sample data only and does not connect to the production API, database, object storage, logging service, or device heartbeat service.

Before sign-in, the app makes one anonymous request to check for an app update. It contains only the app version and update identifiers, with no account or device data. No update is offered to a build under review, and the check stops as soon as the demo session starts.

The five primary navigation destinations are **Home** (the workspace), **Scan**, **Check in**, **Reports**, and **Me**. All authorised business functions are grouped by domain on **Home** and remain available according to the review account's menu permissions. Data-changing actions update an in-memory demo dataset so reviewers can create, edit, submit, approve, clock in, and view the resulting changes across screens. Demo changes reset when the app is restarted or the reviewer signs out.

Navigation follows the standard iOS hierarchy: tapping **Home** returns directly to the workspace root, while a left-edge swipe returns from secondary and tertiary screens to the previous level.

No external hardware is required:

- On Product Query, tap **Use Sample Barcode** to load barcode `9330000000017`.
- Label and receipt printing show the existing preview flow and report a simulated success.
- Attendance uses a fixed demonstration location in Brisbane.
- Image uploads retain a local preview and do not upload the selected file.
- Advertisement videos recorded inside the app are silent and limited to 30 seconds. Recording them never uses the microphone. Reviewers can also select an existing photo or video from the media library; an existing video may contain audio.
- Report and data exports create local sample files.

Permission use is limited to the feature the reviewer opens:

- Camera: barcode scanning, inventory/leave/employee photos, group chat photos, silent advertisement video recording, and video calls between colleagues (only while a call is connected and the user has their camera on).
- Photo Library: employee profile media, business attachments, and advertisement photos or videos.
- Microphone: voice messages in employee group chat (recorded only while the user holds the talk button, up to one minute each) and the store intercom described below (recorded only while the user holds the talk button or the system Talk button, up to 30 seconds each), and voice and video calls between colleagues (only while a call is connected; calls are never recorded). The app never uses the microphone at any other time. Group chat, the intercom and calls need the production chat service, so they are not part of the offline demo.
- Push to Talk and background audio (`push-to-talk`, `audio`): used by the store intercom, and `audio` also keeps a connected call audible when the screen is locked. After clocking in, an employee can turn on the intercom for their store's group chat. The app then joins one system Push to Talk channel, so colleagues on the same shift can be heard with the screen locked and the employee can answer from the system Push to Talk interface. Audio plays only while a colleague is talking; nothing is played or recorded otherwise. The channel is left when the employee turns the intercom off, taps Leave in the system interface, clocks out or signs out. The intercom is limited to accounts granted the group chat permission by the employer.
- Voice over IP (`voip`): used only for voice and video calls between colleagues in the same group chat, up to six people. Every VoIP push reports an incoming call through CallKit straight away; VoIP pushes are not used for anything else. The employee answers or declines in the system call interface. Calls end when the employee hangs up, or after 60 minutes. Calls are limited to accounts granted the call permission by the employer.
- Precise location (only while the app is in use): attendance verification when an employee scans the store QR code to clock in or out, and a login audit record when an employee signs in. A standard username/password sign-in reads location only if access was already granted and never prompts for it. The app never requests background location or "Always" location access.

The persistent banner **App Review Demo / Local sample data / Resets on restart or sign-out** identifies the demo session throughout the app.

## Unlisted distribution

This app is intended for unlisted App Store distribution to Hot Bargain employees and authorised store managers only. It is not a consumer app and has no public self-sign-up. Accounts are provisioned by the employer or an authorised organisation administrator or store manager, including a store-scoped in-app staff creation flow; access is enforced by account, role, store and device permissions. The unlisted link will be shared only through internal or authorised organisation channels. The app can be used on employer-managed devices and authorised employee-owned devices.

Sign-in details are entered in App Review Information and are not repeated here.
