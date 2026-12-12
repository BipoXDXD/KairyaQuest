/** Phase 9 copy: Web Push reminders under Account → Preferences. */
export const phase9RemindersEn = {
  'reminders.title': 'Reminders',
  'reminders.intro': 'Kairya sends one reminder a day, only if something is pending.',
  'reminders.loading': 'Loading your reminders…',
  'reminders.load.offline': 'You are offline. Check your connection to see your reminders.',
  'reminders.load.failed': 'Your reminders could not be loaded right now.',
  'reminders.load.retry': 'Try again',

  'reminders.enable': 'Turn on for this device',
  'reminders.enabling': 'Turning on…',
  'reminders.enable.hour': 'It arrives at {hour}; you can change that later.',
  'reminders.enable.startsTomorrow': 'Starts tomorrow at {hour}.',
  'reminders.active': 'On for this device.',
  'reminders.activePaused': 'On for this device, paused.',
  'reminders.activeQuietHours': 'On for this device, quiet at {hour}.',
  'reminders.enable.offline': 'You are offline. Check your connection and tap turn on again.',
  'reminders.enable.dismissed':
    'The browser still needs your permission. Tap turn on again and choose Allow.',
  'reminders.enable.rateLimited': 'Too many attempts in a row. Wait a moment and try again.',
  'reminders.enable.unavailable': 'The server cannot send reminders right now. Try again later.',
  'reminders.enable.browserTimeout':
    'The browser did not respond. Close the app, open it again and tap turn on.',
  'reminders.enable.failed': 'Reminders could not be turned on. Try again in a moment.',

  'reminders.ios.intro': 'On iPhone and iPad, reminders arrive through the Home Screen app:',
  'reminders.ios.share': 'Tap Share in the browser.',
  'reminders.ios.add': 'Choose Add to Home Screen.',
  'reminders.ios.open': 'Open KairyaQuest from there and come back to this screen.',
  'reminders.ios.version': 'This needs iOS 16.4 or later.',
  'reminders.denied':
    'Notifications are blocked for this site. Allow them in your browser settings and come back here.',
  'reminders.deniedIos':
    'Notifications are blocked. Open Settings > Notifications > KairyaQuest, allow notifications and come back here.',
  'reminders.unsupported':
    'This browser cannot receive reminders. Open KairyaQuest in another browser or device to turn them on.',

  'reminders.hour.label': 'Reminder time (Brasília time)',
  'reminders.hour.help':
    'The lock screen shows only the type of pending item and how many, with no names.',
  'reminders.hour.saved': 'Time saved: {hour}.',
  'reminders.hour.savedTomorrow': 'Time saved: {hour}. Starts tomorrow.',
  'reminders.hour.savedPaused': 'Time saved: {hour}. Nothing will be sent: reminders are paused.',
  'reminders.hour.savedQuietHours':
    'Time saved: {hour}. Nothing will be sent: it falls within your quiet hours.',
  'reminders.hour.failed': 'The time could not be saved. It is still {hour}.',
  'reminders.hour.unconfirmed':
    'We could not confirm whether the new time was saved. Tap Try again to see which one is set.',

  'reminders.blocked.announcePaused': 'Nothing will be sent: reminders are paused.',
  'reminders.blocked.announceQuietHours':
    'Nothing will be sent: {hour} falls within your quiet hours.',
  'reminders.blocked.paused':
    'Reminders are paused: nothing will be sent. To get them again, clear the pause in the form below and save.',
  'reminders.blocked.quietHours':
    'Nothing will be sent: {hour} falls within your quiet hours. Choose another time or change the quiet hours in the form below.',

  'reminders.devices.title': 'Devices',
  'reminders.device.item': '{platform}, {opened}',
  'reminders.device.itemThis': '{platform}, {opened} (this one)',
  'reminders.device.openedToday': 'opened today',
  'reminders.device.openedYesterday': 'opened yesterday',
  'reminders.device.openedDaysAgo': 'opened {days} days ago',
  'reminders.platform.ios': 'iPhone or iPad',
  'reminders.platform.android': 'Android',
  'reminders.platform.macos': 'Mac',
  'reminders.platform.windows': 'Windows',
  'reminders.platform.linux': 'Linux',
  'reminders.platform.other': 'Other device',

  'reminders.turnOff': 'Turn off',
  'reminders.turnOff.name': 'Turn off {device}',
  'reminders.turnOff.doneThis': 'Reminders are off for this device.',
  'reminders.turnOff.doneOther':
    'Reminders are off for {platform}. They can only be turned back on from that device.',
  'reminders.turnOff.browserTimeout':
    'The browser did not respond. Check below whether this device still shows as on.',
  'reminders.turnOff.offlineThis':
    'You are offline. Reminders could not be turned off and are still on for this device.',
  'reminders.turnOff.offlineOther':
    'You are offline. Reminders could not be turned off and are still on for {platform}.',
  'reminders.turnOff.failedThis':
    'Reminders could not be turned off and are still on for this device. Try again.',
  'reminders.turnOff.failedOther':
    'Reminders could not be turned off and are still on for {platform}. Try again.',

  'reminders.test': 'Send a test',
  'reminders.test.sending': 'Sending…',
  'reminders.test.sent': 'Test sent. It should arrive in a moment.',
  'reminders.test.expired':
    'This device is no longer registered. Turn reminders on again to keep getting them.',
  'reminders.test.rateLimited': 'Too many tests in a short time. Wait a moment and try again.',
  'reminders.test.pushFailed':
    'The browser notification service did not accept the test. Try again in a few minutes.',
  'reminders.test.offline': 'You are offline. The test could not be confirmed as sent.',
  'reminders.test.failed': 'The test could not be sent right now. Try again in a moment.',

  'reminders.updating': 'An app update is in progress. Try again in a moment.',

  'reminders.offer.question': 'Want me to remind you when the app is closed?',
  'reminders.offer.configure': 'Set up',
  'reminders.offer.notNow': 'Not now',
  'reminders.offer.dismissed':
    'All right. If you change your mind, turn reminders on in Account, Kairya preferences, Reminders.',

  'legal.privacy.section.services.reminders':
    'Reminders on your device: daily reminders are optional and only work if you turn them on. The notification goes through your browser’s notification service (Google, Apple, Mozilla or Microsoft) with encrypted content, and shows only the type of pending item and counts, with no mission or deck names. To deliver it, we keep the address and encryption keys your browser created for the device, the platform, and the dates it was turned on and last used, until you turn it off or go 30 days without opening the app on it. The time you choose stays in your account. To turn it off, open Account, Kairya preferences, Reminders and tap Turn off.',
} as const
