// A compact built-in emoji set for board icons, with words to search by.
// One emoji per line: "<emoji> <keywords…>". No network needed.

const RAW = `
😀 grinning smile happy face
😃 smiley happy joy face
😄 smile laugh happy face
😁 grin teeth happy face
😆 laughing lol face
😅 sweat relief laugh face
😂 joy tears laugh lol face
🙂 slight smile face
😉 wink face
😊 blush smile happy face
😇 angel halo innocent face
🥰 love hearts adore face
😍 heart eyes love face
🤩 star struck wow face
😘 kiss love face
😋 yum tasty face
😜 tongue wink silly face
🤪 zany crazy silly face
🤗 hug face
🤔 thinking hmm question face
🤫 shush quiet secret face
🤨 raised eyebrow doubt face
😐 neutral meh face
😏 smirk face
😴 sleep tired zzz face
🤯 mind blown exploding face
🥳 party celebrate face
😎 cool sunglasses face
🤓 nerd glasses study face
🧐 monocle inspect face
😕 confused face
😮 surprised wow face
😢 cry sad tear face
😭 sob crying sad face
😤 triumph huff face
😡 angry mad rage face
🤬 swearing angry face
💀 skull dead
👻 ghost boo halloween
👽 alien ufo
🤖 robot bot ai
💩 poop
😺 cat smile
👋 wave hello hand
👍 thumbs up yes like ok
👎 thumbs down no dislike
👏 clap applause
🙌 raised hands celebrate
🙏 pray please thanks
💪 muscle strong flex gym
✍️ writing hand write
👀 eyes look see watch
🧠 brain mind think smart
❤️ red heart love
🧡 orange heart
💛 yellow heart
💚 green heart
💙 blue heart
💜 purple heart
🖤 black heart
🤍 white heart
💔 broken heart
💯 hundred perfect score
💡 bulb idea light
🔥 fire hot lit flame
✨ sparkles magic shine new
⭐ star favorite
🌟 glowing star shine
⚡ lightning zap energy power
💥 boom collision bang
💫 dizzy star
🎯 target goal bullseye focus
🚀 rocket launch ship fast space
🏆 trophy winner award cup
🥇 gold medal first win
🎉 party tada celebrate confetti
🎊 confetti ball celebrate
🎁 gift present birthday
🎈 balloon party
🎂 cake birthday
📝 memo note write pencil paper
📒 ledger notebook
📓 notebook journal
📔 notebook decorative journal
📕 book red closed
📗 book green
📘 book blue
📙 book orange
📚 books library study read
📖 open book read
🔖 bookmark
📄 page document file
📃 page curl document
📑 tabs bookmark pages
📋 clipboard list tasks
📌 pin pushpin
📍 round pin location map
📎 paperclip attach
✂️ scissors cut
🖊️ pen write
✏️ pencil write edit draw
🖍️ crayon draw
🖌️ paintbrush paint art
🗂️ dividers folder organize
📁 folder file
📂 open folder
🗃️ card box archive
🗄️ cabinet files archive
🗒️ notepad spiral notes
🗓️ calendar spiral schedule
📅 calendar date
📆 tear off calendar date
📈 chart up growth trend
📉 chart down decline
📊 bar chart stats data
🧾 receipt bill
💼 briefcase work business job
🏢 office building work
🧮 abacus math count
🔍 search magnify find
🔎 search right magnify
🔒 lock secure private
🔓 unlock open
🔑 key password
🗝️ old key
🛠️ tools build fix
🔧 wrench fix tool settings
🔨 hammer build tool
⚙️ gear settings cog
🧰 toolbox kit
🧪 test tube lab science experiment
🔬 microscope science research
🔭 telescope astronomy
🧲 magnet attract
💻 laptop computer code work
🖥️ desktop computer screen
⌨️ keyboard type
🖱️ mouse computer
📱 phone mobile
☎️ telephone call
📞 phone receiver call
📷 camera photo
🎥 movie camera film video
📺 television tv
📻 radio
🎙️ microphone podcast record
🎧 headphones music listen
🎵 music note song
🎶 notes music
🎸 guitar music
🎹 piano keyboard music
🥁 drum music
🎨 art palette paint design
🎬 clapper film movie
🎮 game controller play
🕹️ joystick game arcade
🎲 dice game chance
🧩 puzzle piece
♟️ chess pawn strategy
🃏 joker card
🏀 basketball sport
⚽ soccer football sport
🏈 american football sport
⚾ baseball sport
🎾 tennis sport
🏐 volleyball sport
🏓 ping pong table tennis
🥊 boxing glove
🏋️ weight lifting gym workout
🚴 cycling bike
🏃 running run exercise
🧘 yoga meditate calm
🏊 swimming swim
⛰️ mountain hike
🏔️ snow mountain
🏕️ camping tent
🏖️ beach vacation holiday
🏝️ island tropical vacation
🌋 volcano
🗺️ map world travel
🧭 compass direction navigate
🌍 earth globe europe africa world
🌎 earth americas globe world
🌏 earth asia globe world
✈️ airplane travel flight
🚗 car drive
🚕 taxi
🚌 bus
🚆 train travel
🚲 bicycle bike
🛵 scooter
⛵ sailboat boat
🚢 ship boat cruise
🏠 house home
🏡 home garden house
🏰 castle
🏛️ classical building museum
🏥 hospital health
🏫 school education
🏦 bank money
🛒 cart shopping buy
🛍️ shopping bags buy
💰 money bag cash rich
💵 dollar money cash
💳 credit card pay
💎 gem diamond jewel
⏰ alarm clock time
⏳ hourglass time wait
⌛ hourglass done time
🕐 clock time hour
📦 package box ship delivery
📮 postbox mail
✉️ envelope mail email letter
📧 email mail
📨 incoming envelope mail inbox
📥 inbox tray
📤 outbox tray send
🔔 bell notification alert
📣 megaphone announce
📢 loudspeaker announce
💬 speech bubble chat comment
💭 thought bubble think
🗨️ speech left chat
🗣️ speaking head talk
👤 person user profile
👥 people users group team
👪 family
🧑‍💻 technologist coder developer
👩‍🎓 student graduate
👨‍🍳 cook chef
🧑‍🎨 artist painter
🌱 seedling plant grow sprout
🌿 herb leaf plant
🍀 clover luck four leaf
🍁 maple leaf autumn fall
🍂 fallen leaves autumn
🌵 cactus desert plant
🌲 evergreen tree pine
🌳 tree deciduous
🌴 palm tree tropical
🌸 cherry blossom flower spring
🌹 rose flower
🌻 sunflower flower
🌷 tulip flower
💐 bouquet flowers
🍄 mushroom
🌞 sun face sunny
☀️ sun sunny weather
🌙 moon night crescent
⭐ star night
☁️ cloud weather
🌧️ rain cloud weather
⛈️ storm thunder weather
❄️ snowflake cold winter
☃️ snowman winter
🌈 rainbow
🌊 wave ocean sea water
💧 droplet water
☔ umbrella rain
🐶 dog puppy pet
🐱 cat kitten pet
🐭 mouse
🐰 rabbit bunny
🦊 fox
🐻 bear
🐼 panda
🐨 koala
🐯 tiger
🦁 lion
🐮 cow
🐷 pig
🐸 frog
🐵 monkey
🐔 chicken
🐧 penguin
🐦 bird
🦉 owl wise night
🦄 unicorn magic
🐝 bee honey busy
🦋 butterfly
🐢 turtle slow
🐍 snake python
🐙 octopus
🐳 whale
🐬 dolphin
🐟 fish
🦀 crab
🐌 snail slow
🐞 ladybug bug
🐛 bug caterpillar
🦖 dinosaur t-rex
🍎 apple red fruit
🍊 orange tangerine fruit
🍋 lemon fruit
🍌 banana fruit
🍉 watermelon fruit
🍇 grapes fruit
🍓 strawberry fruit
🍒 cherries fruit
🍑 peach fruit
🥑 avocado
🥕 carrot vegetable
🌽 corn
🥦 broccoli vegetable
🍞 bread
🧀 cheese
🍳 cooking egg pan breakfast
🍔 burger hamburger food
🍕 pizza food
🌮 taco food
🍣 sushi food
🍜 noodles ramen food
🍝 spaghetti pasta food
🥗 salad healthy food
🍩 doughnut donut sweet
🍪 cookie sweet
🍫 chocolate sweet
🍿 popcorn movie snack
☕ coffee hot drink cafe
🍵 tea drink
🧋 bubble tea boba drink
🍺 beer drink
🍷 wine drink
🥂 cheers toast celebrate
🍽️ plate fork knife dinner
✅ check done complete yes
☑️ checkbox done
✔️ check mark
❌ cross no wrong cancel
❗ exclamation important alert
❓ question help
⚠️ warning caution
🚫 prohibited no forbidden
⛔ no entry stop
🛑 stop sign
♻️ recycle
🔴 red circle
🟠 orange circle
🟡 yellow circle
🟢 green circle
🔵 blue circle
🟣 purple circle
⚫ black circle
⚪ white circle
🟥 red square
🟦 blue square
🟩 green square
🟨 yellow square
🔶 orange diamond
🔷 blue diamond
➕ plus add
➖ minus
➡️ right arrow
⬆️ up arrow
🔁 repeat loop
🔄 refresh sync arrows
🆕 new
🆗 ok
🆒 cool
🔝 top
♾️ infinity forever
🏁 checkered flag finish race
🚩 red flag
🏳️ white flag
🎌 crossed flags
🇺🇸 usa flag america
🇬🇧 uk flag britain
🇪🇺 eu flag europe
🇫🇷 france flag
🇩🇪 germany flag
🇪🇸 spain flag
🇮🇹 italy flag
🇯🇵 japan flag
🇨🇳 china flag
🇮🇳 india flag
🇧🇷 brazil flag
🇨🇦 canada flag
🇲🇦 morocco flag
🇪🇬 egypt flag
🇸🇦 saudi arabia flag
🇹🇷 turkey flag
`;

export const EMOJI = RAW.trim().split('\n').map((line) => {
  const i = line.indexOf(' ');
  return { e: line.slice(0, i), k: line.slice(i + 1).toLowerCase() };
}).filter((x, i, all) => all.findIndex((y) => y.e === x.e) === i);
