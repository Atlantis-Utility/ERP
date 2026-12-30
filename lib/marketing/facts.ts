import { SERVICES } from "@/lib/leads/service-fit";

/**
 * Everything the writer is allowed to claim.
 *
 * Taken from atlantisutility.com and from the services catalogue the lead
 * pages already use. A post goes out in the company's name, so if a fact
 * isn't here the model is told to leave it out. Add to this list to widen
 * what it can write about.
 */
export const COMPANY_FACTS = [
  "Atlantis Utility, Inc. is based at 1445 Donlon St, Ste 14, Ventura, California.",
  "Roots in business phones going back to 1984, now in VoIP and the cloud. Led by CEO Baljinder Singh.",
  "One team for the phones and the network behind them: IT, routers, switches, Wi-Fi, cabling and cameras. We can also work alongside an IT provider the business already has.",
  "Phones are configured and tested before shipping, then plug in ready to use. Greetings, menus and ring order are set up for the customer.",
  "A switch is planned: the old service stays on until the numbers have moved, and the transfer date is agreed with the customer.",
  "Number porting: main, direct, toll-free and fax numbers can usually move, so signs, cards and listings stay right. We handle the paperwork.",
  "Auto attendant: greets every caller and sends them to the right person or department.",
  "Ring groups and call queues send a call to the next available person.",
  "Mobile app: staff answer the business number from anywhere. Call forwarding can go to a cell, a coworker or another office.",
  "Voicemail to email: voicemails arrive in an inbox as audio files.",
  "After-hours rules can forward urgent calls or take a message.",
  "AI receptionist, an add-on: answers the business number, asks what the caller needs in their own words, routes the call or takes a message, day or night. The business decides the rules.",
  "AI agents, an add-on, can also answer common questions, book appointments, open support tickets and pass sales calls to a person.",
  "Business texting: customers text the number they already know, and staff reply from the app with texts, photos and files.",
  "Shared SMS inbox: a whole team answers customer texts together, with notes, tasks, templates and scheduled texts.",
  "Multiple locations on one system: transfer calls and dial coworkers by extension.",
  "Copper (POTS) lines are being phased out by carriers in stages. Fire alarm panels, elevator phones, gate and door entry, security alarms, fax machines, older card terminals, emergency phones and freezer or boiler alarms may still use them. We help find each line and plan its replacement.",
  "Managed IT: internet and router, firewall, switches, Wi-Fi, phones and cabling, documented and looked after by one team.",
  "Network security: firewalls, separate guest Wi-Fi, changed default passwords, updates on network equipment, access removed when staff leave.",
  "Network cabling: labeled runs to desks, Wi-Fi access points and cameras, back to an organized closet.",
  "Security cameras planned around what the business needs to see: entrances, registers, parking, storage.",
  "Custom software and AI agents built around how a business works.",
  "We offer a free consultation, requested at atlantisutility.com.",
  ...Object.values(SERVICES).map((s) => `${s.label}: ${s.blurb}.`),
].join("\n- ");

/** Problems worth opening a post with. From the site's own guides and industry pages. */
export const PAIN_POINTS = [
  "Any small business: a caller who gets no answer often leaves no voicemail and tries the next name in the search results.",
  "Any small business: every call rings one desk, so one busy person means nobody answers.",
  "Any small business: after hours, calls go to a voicemail nobody checks until morning.",
  "Owners on the road: calls to the office go unanswered because staff can only pick up at their desks.",
  "Owners giving out a personal cell number, then never being off work.",
  "Property and building managers: nobody knows which old lines run the alarm, elevator or gate, until a retirement notice sets the deadline.",
  "Anyone afraid to switch: worry about losing the number, days of downtime, or a system nobody understands.",
  "Clinics: patients call about appointments, billing and refills while the front desk is checking people in.",
  "Contractors and trades: crews, suppliers and clients all calling while everyone is on a job site.",
  "Real estate: a missed call can be a missed client.",
  "Restaurants and hospitality: the phone rings during the rush.",
  "Offices with several sites: moving a caller to another location means giving them a different number.",
  "Offices with several vendors: the phone company blames the internet, the internet company blames the network.",
  "Offices with an unlabeled network closet: every small change becomes a hunt.",
  "Any business: guests, card readers and office computers all on one Wi-Fi with an old password.",
].join("\n- ");

/** Where a post can send people, with the phrases people search for. Every path is live on the site. */
export const PAGES = {
  "/": ["business phone systems Ventura", "small business phone company"],
  "/business-phone-systems": ["business phone system", "office phone system", "small business phones"],
  "/business-voip": ["business VoIP", "VoIP phone service", "cloud phone system"],
  "/ai-voice-agents/ai-receptionist": ["AI receptionist", "after-hours answering", "answer missed calls"],
  "/business-sms": ["business texting", "text from your business number"],
  "/number-porting": ["keep your business number", "number porting", "switch phone providers"],
  "/pots-line-replacement": ["POTS line replacement", "copper line retirement", "elevator and alarm phone lines"],
  "/it-services/managed-it-services": ["managed IT services", "small business IT support"],
  "/it-services/network-security": ["network security for small business", "business firewall", "guest Wi-Fi"],
  "/network-cabling": ["network cabling", "office data cabling", "structured cabling"],
  "/security-systems": ["business security cameras", "security camera installation"],
  "/industries": ["phone systems by industry"],
  "/industries/healthcare": ["medical office phone system", "clinic phone system"],
  "/reviews": ["Atlantis Utility reviews"],
  "/blog/copper-line-retirement": ["copper line retirement guide"],
  "/blog/real-cost-of-missed-business-calls": ["cost of missed calls", "missed business calls"],
  "/blog/what-to-expect-when-switching-phone-systems": ["switching phone systems", "how to switch business phones"],
} satisfies Record<string, string[]>;

export type PagePath = keyof typeof PAGES;

/** US commercial email must carry a postal address and a way to opt out. */
export const EMAIL_FOOTER =
  "Atlantis Utility, Inc., 1445 Donlon St, Ste 14, Ventura, CA\n" +
  "If you'd rather not hear from us, reply \"no thanks\" and we won't email again.";
