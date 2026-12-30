import { composeCaption } from "./captions";
import type { PagePath } from "./facts";
import { PLATFORMS, type Platform, type Slide } from "./types";

interface Starter {
  theme: string;
  angle: string;
  headline: string;
  subline: string;
  slides: Slide[];
  /** Videos: said over the opening. */
  voiceover?: string;
  link: PagePath;
  /** LinkedIn, Facebook and Instagram. */
  text: string;
  /** Google and Pinterest, where people arrive by searching. */
  search: string;
  /** TikTok. */
  short: string;
  tags: string[];
}

/**
 * The first week, one per weekday from Sunday, in that day's format. Loaded
 * once, as drafts. Two of them also show the AI what good looks like.
 */
export const STARTER_WEEK: Starter[] = [
  {
    theme: "Be honest",
    angle: "For anyone who answers an office phone. Pain: small daily phone annoyances. Outcome: a conversation that tells you what bothers them.",
    headline: "Which one drives you crazier?",
    subline: "Phone tag, hold music, or \"let me transfer you.\"",
    slides: [],
    link: "/business-phone-systems",
    text: "Phone tag. Hold music. \"Let me transfer you.\"\n\nEvery office has one phone habit that makes everybody sigh. Which one is yours?\n\nTell us in the comments. If there's a simple fix, we'll reply with it.",
    search: "Phone tag, dropped transfers and one line that's always busy are usually setup problems, not people problems. Our Ventura team sets up business phone systems so calls reach the right person.",
    short: "Phone tag, hold music, or \"let me transfer you\"? Pick the worst one.",
    tags: ["officelife", "smallbusiness", "businessphones", "ventura", "customerservice"],
  },
  {
    theme: "Copper lines",
    angle: "For property managers and owners with a building. Pain: forgotten copper lines on life-safety equipment. Outcome: every line found and planned before a deadline.",
    headline: "Your fire alarm may be on a phone line that's going away",
    subline: "5 places old copper lines hide",
    slides: [
      { title: "The fire alarm panel", body: "It may dial the monitoring center over an old copper line." },
      { title: "The elevator phone", body: "The emergency phone in the cab needs a line that works on its worst day." },
      { title: "The gate or door entry", body: "That call box rings a phone every time a visitor arrives." },
      { title: "The fax and the card terminal", body: "Older machines still dial out to do their job." },
      { title: "The freezer or boiler alarm", body: "It only calls when something fails. So nobody notices the line." },
      { title: "Find yours before the notice comes", body: "We'll help you trace every line and plan each switch." },
    ],
    link: "/pots-line-replacement",
    text: "Nobody thinks about the elevator phone until somebody is stuck in the elevator.\n\nCarriers are retiring copper phone lines in stages. The office phones are the easy part. The lines people forget are the ones behind the fire alarm, the elevator, the gate and the freezer.\n\nOnce a retirement notice arrives, somebody else has picked your deadline. Start with last month's phone bill: for every line on it, can you say what it's plugged into?\n\nIf not, we'll help you find out.",
    search: "Copper line retirement affects more than office phones. Fire alarm panels, elevator phones, gate entry and fax machines may still use POTS lines. We help businesses find each line and plan its replacement.",
    short: "Your fire alarm might be on a phone line that's going away.",
    tags: ["propertymanagement", "copperretirement", "smallbusiness", "facilitymanagement", "ventura"],
  },
  {
    theme: "Missed calls",
    angle: "For shops and offices with a small team. Pain: a new customer calls, nobody can pick up, and they're gone. Outcome: the call reaches somebody.",
    headline: "12:15 p.m. A new customer calls.",
    subline: "Your one front desk person is helping someone else.",
    voiceover: "It's quarter past twelve, and a brand new customer is calling. But your one front desk person is busy with somebody else.",
    slides: [
      { title: "It rings. And rings.", body: "They don't leave a voicemail.", say: "So it rings. And it keeps ringing. And they don't leave a message." },
      { title: "They call the next name in the search results.", body: "You never find out they called.", say: "They just call the next name in the search results, and you never even find out." },
      { title: "Now run it again.", body: "A greeting answers. The call rings the next free person, or your cell.", say: "Okay, now run it again. This time a greeting picks up, and the call goes to whoever's free. Or to your cell." },
      { title: "Same team. Same lunch hour.", body: "This time, somebody says hello.", say: "Same team, same lunch hour. Only now, somebody actually says hello." },
      { title: "Where do your calls go at 12:15?", body: "We'll look at your setup with you, free.", say: "So where do your calls go at lunch? We'll take a look with you, for free." },
    ],
    link: "/blog/real-cost-of-missed-business-calls",
    text: "Picture 12:15 on a Tuesday. Your front desk is helping a customer. The phone rings, and rings, and stops.\n\nThat was somebody new. They didn't leave a voicemail. They called the next name in the search results.\n\nIt isn't a staffing problem. It's one phone ringing on one desk. A call can greet the caller, then ring the next free person, or your cell.\n\nTry it today: call your own business at lunch. What happens?",
    search: "Missed business calls often come down to setup: every call rings one desk. Auto attendants, ring groups and a mobile app help a small team answer more of them. Based in Ventura, with a free consultation.",
    short: "The customer you never knew you lost.",
    tags: ["smallbusinesstips", "missedcalls", "smallbusinessowner", "customerservice", "ventura"],
  },
  {
    theme: "Switching",
    angle: "For owners putting off a change. Pain: fear of losing the number everyone knows. Outcome: new phones, same number.",
    headline: "Keep the number on your truck.",
    subline: "Change everything behind it.",
    slides: [],
    link: "/number-porting",
    text: "You'd switch phone companies, but everybody has your number.\n\nIt's on the truck. The sign. The fridge magnet from years ago. So the old phone system stays another year.\n\nIn most cases, the number can move with you. We handle the paperwork, agree the date with you, and your old service stays on until the transfer is done.\n\nYour customers dial the same number. Only what answers is new.",
    search: "Keep your business phone number when you switch providers. We handle the number porting paperwork and agree the transfer date with you. Main, toll-free and fax numbers can usually move.",
    short: "New phones. Same number on the truck.",
    tags: ["smallbusinessowner", "contractorlife", "businessphones", "voip", "ventura"],
  },
  {
    theme: "Customer story",
    angle: "For anyone dreading a phone system change. Pain: expecting a painful install. Outcome: a real customer's words about how easy it was.",
    headline: "A winery replaced all of its phones",
    subline: "Here's how they described it",
    slides: [
      { title: "What most people expect", body: "Downtime, confusion, and a week of nobody knowing how to transfer a call." },
      { title: "What the winery said about the install", body: "\"Extremely time efficient, so happy with not only the install, but how easy they made it...\"" },
      { title: "And about working with us", body: "\"...one of the better experiences we have had here at the winery across all of the vendors we have used.\"" },
      { title: "What makes a switch calm", body: "Phones arrive set up and tested. Old service stays on until your numbers have moved." },
      { title: "Putting off your own switch?", body: "Tell us what worries you most. The consultation is free." },
    ],
    link: "/reviews",
    text: "Nobody looks forward to replacing the phone system.\n\nA winery we work with replaced all of theirs. Their review: \"Pricing, quality and ease made it one of the better experiences we have had here at the winery across all of the vendors we have used.\"\n\nThe calm part is planning. Phones arrive already set up and tested. The old service stays on until the numbers have moved.\n\nWhat's stopping you from switching?",
    search: "How hard is it to replace a business phone system? One winery called it \"one of the better experiences we have had here at the winery across all of the vendors we have used.\" Phones arrive set up and tested.",
    short: "They replaced every phone. Then they wrote this.",
    tags: ["customerstory", "smallbusiness", "winery", "businessphones", "venturacounty"],
  },
  {
    theme: "After hours",
    angle: "For owners whose calls keep coming after closing. Pain: calls at 7 p.m. go to a voicemail nobody hears until morning. Outcome: callers get an answer, and you get your evening.",
    headline: "It's 7 p.m. You're closed.",
    subline: "Your phone doesn't know that.",
    voiceover: "It's seven at night. You're closed, you're sitting down to dinner. The thing is, your phone doesn't know that.",
    slides: [
      { title: "A caller has a real problem.", body: "They get a beep and a voicemail box.", say: "Somebody calls with a real problem. What they get is a beep." },
      { title: "You hear it at 8 a.m.", body: "By then, they may have called somebody else.", say: "You hear the message at eight the next morning. By then, they may have found somebody else." },
      { title: "Here's the other version.", body: "An AI receptionist picks up and asks what they need.", say: "Here's the other version. An AI receptionist picks up, and asks what they need." },
      { title: "Urgent? It goes to your on-call number.", body: "Everything else becomes a message for the morning.", say: "If it's urgent, it goes to your on-call number. If it isn't, it can wait until morning." },
      { title: "You set the rules. You get your evening back.", body: "Ask us how it would answer for you.", say: "You decide what counts as urgent. And you get to finish your dinner." },
    ],
    link: "/ai-voice-agents/ai-receptionist",
    text: "Call your own business tonight at 7. What does a customer hear?\n\nFor many small businesses it's a beep, and a message nobody plays until morning.\n\nAn AI receptionist can pick up instead. It asks what the caller needs, sends the urgent ones to your on-call number and takes a message for the rest. You decide what counts as urgent.\n\nYour customers get an answer. You get your dinner.",
    search: "An AI receptionist answers your business phone after hours, asks what the caller needs, sends urgent calls to your on-call number and takes messages for the rest. You set the rules.",
    short: "You're closed. Your phone isn't.",
    tags: ["smallbusinessowner", "aireceptionist", "worklifebalance", "smallbusinesstips", "ventura"],
  },
  {
    theme: "Customer story",
    angle: "For any business that would stop without phones. Pain: the lines go dead and nobody picks up at the provider. Outcome: a real customer back on in 10 minutes.",
    headline: "The phones went dead. 10 minutes later, they were back.",
    subline: "A customer's story, in their own words",
    slides: [],
    link: "/reviews",
    text: "The phones just stopped.\n\nHere's what happened next, from the customer's own review: \"Our business unexpectedly lost phone service, and when I called, their team quickly identified the issue and had our phone lines back up and running within 10 minutes.\"\n\nThings break. What matters is who picks up when you call about it.\n\nDo you know who you'd call?",
    search: "Business phones down? One customer's review: \"their team quickly identified the issue and had our phone lines back up and running within 10 minutes.\" Local business phone support from Ventura.",
    short: "Phones dead. Then this happened.",
    tags: ["customerreview", "smallbusiness", "businessphones", "ventura", "customerservice"],
  },
];

export function starterCaptions(post: Starter, platforms: Platform[]) {
  const words = (p: Platform) =>
    p === "tiktok" ? post.short : p === "googlebusiness" || p === "pinterest" ? post.search : post.text;
  return Object.fromEntries(
    platforms.map((p) => [p, composeCaption(words(p), post.link, post.tags, p, PLATFORMS.find((x) => x.key === p)!.max)]),
  ) as Partial<Record<Platform, string>>;
}
