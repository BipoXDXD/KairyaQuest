// Superfície pública da feature: as outras áreas importam só daqui.
export { readReminderSupport, type ReminderSupport } from './deviceSupport'
export { reminderSyncSettled } from './deviceQueue'
export { ReminderDeviceSync } from './ReminderDeviceSync'
export { ReminderOffer, type ReminderOfferProps } from './ReminderOffer'
export { RemindersSection, type RemindersSectionProps } from './RemindersSection'
export {
  disableThisDevice,
  enableReminders,
  readReminderDevice,
  type ReminderDevice,
} from './reminderDevice'
export {
  activateDevice,
  fetchReminders,
  removeDevice,
  renewDevice,
  sendTestReminder,
  updateReminders,
  type DevicePlatform,
  type DeviceSubscription,
  type ReminderDeviceRead,
  type RemindersRead,
  type RemindersUpdate,
} from './remindersApi'
