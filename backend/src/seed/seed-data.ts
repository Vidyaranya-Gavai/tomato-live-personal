// What `npm run db:seed` puts in a database: a small, made-up Pune, so the frontends have something to show.
// The restaurants are invented (any resemblance to a real place is chance); prices are in rupees.

// Around Shaniwar Wada, the centre of the eval hook's default area as well.
export const PUNE = { lat: 18.5204, lng: 73.8567 };

export interface SeedMenuItem {
  name: string;
  description: string;
  price: number;
}

export interface SeedRestaurant {
  name: string;
  // The restaurant's owner, who signs in to manage it.
  owner: string;
  lat: number;
  lng: number;
  avgPrepMin: number;
  menu: SeedMenuItem[];
}

export interface SeedPerson {
  name: string;
  // Where a customer's orders are delivered unless an order says otherwise.
  lat?: number;
  lng?: number;
}

export const RESTAURANTS: SeedRestaurant[] = [
  {
    name: 'Shivaji Thali House',
    owner: 'Suresh Bhosale',
    lat: 18.5158,
    lng: 73.8554,
    avgPrepMin: 15,
    menu: [
      { name: 'Veg thali', description: 'Two sabzis, dal, rice, chapati, salad and sweet', price: 180 },
      { name: 'Maharashtrian thali', description: 'With puran poli, amti and bhakri', price: 220 },
      { name: 'Misal pav', description: 'Spicy sprouts curry, farsan, two pav', price: 110 },
      { name: 'Sabudana khichdi', description: 'Sago with peanuts and potato', price: 90 },
      { name: 'Batata vada', description: 'Two pieces, with garlic chutney', price: 40 },
      { name: 'Thalipeeth', description: 'Multigrain flatbread with curd', price: 100 },
      { name: 'Masala taak', description: 'Spiced buttermilk', price: 30 },
      { name: 'Shrikhand', description: 'Sweet strained yoghurt with saffron', price: 70 },
    ],
  },
  {
    name: 'Camp Street Biryani',
    owner: 'Imran Shaikh',
    lat: 18.5158,
    lng: 73.879,
    avgPrepMin: 22,
    menu: [
      { name: 'Chicken dum biryani', description: 'Slow-cooked, with raita', price: 260 },
      { name: 'Mutton biryani', description: 'Bone-in mutton, with raita', price: 340 },
      { name: 'Veg biryani', description: 'Vegetables and paneer', price: 190 },
      { name: 'Egg biryani', description: 'Boiled eggs in masala rice', price: 210 },
      { name: 'Chicken 65', description: 'Fried and tossed with curry leaves', price: 220 },
      { name: 'Raita', description: 'Cucumber and mint yoghurt', price: 40 },
      { name: 'Mirchi ka salan', description: 'Peanut and sesame chilli curry', price: 50 },
      { name: 'Gulab jamun', description: 'Two pieces, warm', price: 60 },
    ],
  },
  {
    name: 'Koregaon Park Café',
    owner: 'Meera Nair',
    lat: 18.5362,
    lng: 73.883,
    avgPrepMin: 12,
    menu: [
      { name: 'Cappuccino', description: 'Double shot, steamed milk', price: 150 },
      { name: 'Cold coffee', description: 'With vanilla ice cream', price: 170 },
      { name: 'Avocado toast', description: 'Sourdough, chilli flakes, poached egg', price: 290 },
      { name: 'Penne arrabbiata', description: 'Tomato, garlic and chilli', price: 320 },
      { name: 'Club sandwich', description: 'Grilled chicken, egg, lettuce, fries', price: 260 },
      { name: 'Blueberry cheesecake', description: 'A slice', price: 240 },
      { name: 'Walnut brownie', description: 'With a scoop of ice cream', price: 210 },
    ],
  },
  {
    name: 'Deccan Dosa Corner',
    owner: 'Ramesh Shetty',
    lat: 18.5167,
    lng: 73.8412,
    avgPrepMin: 10,
    menu: [
      { name: 'Plain dosa', description: 'Crisp, with sambar and two chutneys', price: 70 },
      { name: 'Masala dosa', description: 'Potato filling', price: 90 },
      { name: 'Mysore masala dosa', description: 'Red chutney spread, potato filling', price: 110 },
      { name: 'Onion rava dosa', description: 'Crisp semolina dosa', price: 120 },
      { name: 'Set dosa', description: 'Three soft dosas with vegetable sagu', price: 95 },
      { name: 'Uttapam', description: 'Onion and tomato', price: 100 },
      { name: 'Idli sambar', description: 'Two idlis', price: 60 },
      { name: 'Medu vada', description: 'Two pieces', price: 70 },
      { name: 'Rava upma', description: 'With coconut chutney', price: 60 },
      { name: 'Filter coffee', description: 'South Indian, in a cup', price: 40 },
    ],
  },
  {
    name: 'Shivajinagar Burger Bar',
    owner: 'Kabir Khan',
    lat: 18.5314,
    lng: 73.8446,
    avgPrepMin: 14,
    menu: [
      { name: 'Classic veg burger', description: 'Potato and pea patty, cheese, lettuce', price: 140 },
      { name: 'Chicken burger', description: 'Crumb-fried, spicy mayo', price: 190 },
      { name: 'Peri peri fries', description: 'A large portion', price: 120 },
      { name: 'Paneer tikka wrap', description: 'Grilled paneer, onions, mint chutney', price: 170 },
      { name: 'Chocolate shake', description: 'Thick, 350 ml', price: 160 },
      { name: 'Coleslaw', description: 'A small tub', price: 60 },
    ],
  },
  {
    name: 'Karve Road Chaat Gali',
    owner: 'Gopal Sharma',
    lat: 18.5089,
    lng: 73.827,
    avgPrepMin: 9,
    menu: [
      { name: 'Pani puri', description: 'Six pieces with spiced water', price: 50 },
      { name: 'Bhel puri', description: 'Puffed rice, sev, tamarind', price: 70 },
      { name: 'Sev puri', description: 'Six pieces', price: 70 },
      { name: 'Dahi puri', description: 'Six pieces with curd and sweet chutney', price: 80 },
      { name: 'Ragda pattice', description: 'Potato patties on white-pea curry', price: 90 },
      { name: 'Pav bhaji', description: 'Buttered, two pav', price: 130 },
      { name: 'Vada pav', description: 'The classic', price: 30 },
      { name: 'Masala soda', description: 'Lemon and spices', price: 40 },
      { name: 'Jalebi', description: '100 g, fresh', price: 60 },
    ],
  },
];

export const CUSTOMERS: SeedPerson[] = [
  { name: 'Aarav Kulkarni', lat: 18.523, lng: 73.865 },
  { name: 'Ananya Deshpande', lat: 18.512, lng: 73.848 },
  { name: 'Vihaan Joshi', lat: 18.533, lng: 73.858 },
];

export const RIDERS: SeedPerson[] = [
  { name: 'Rohan Patil' },
  { name: 'Sneha More' },
  { name: 'Aditya Jadhav' },
  { name: 'Pooja Shinde' },
  { name: 'Karan Pawar' },
  { name: 'Neha Gaikwad' },
];
