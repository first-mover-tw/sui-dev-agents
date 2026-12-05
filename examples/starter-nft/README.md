# Starter NFT - SUI Move NFT Example

A minimal NFT implementation on SUI. Display is registered after publish (see below).

## What's Included

- **NFT Module**: Basic NFT with metadata (name, description, image URL)
- **Publisher**: `init` claims the package `Publisher` and sends it to the publisher, which is what you need to register Display
- **Mint Function**: Create new NFTs with custom metadata
- **Transfer Function**: Transfer NFTs between addresses
- **Tests**: Example test cases

## Directory Structure

```
starter-nft/
├── Move.toml           # Package configuration
├── sources/
│   └── nft.move       # Main NFT module
└── tests/
    └── nft_tests.move # Test cases (optional)
```

## Quick Start

### Build
```bash
sui move build
```

### Test
```bash
sui move test
```

### Deploy
```bash
sui client publish --gas-budget 2000000000
```

Publishing costs 1 SUI + 0.01 SUI per module + 0.01 SUI per dependency up front since Protocol 143, so the budget must be above that.

## Register Display after publish

`init` does not create a Display. `sui::display::new_with_fields` aborts `ENoLongerSupported` on current framework versions, and Display V2 (`sui::display_registry`) takes the shared `DisplayRegistry` (system object `0xd`) as `&mut`, which `init` cannot receive. Register Display in a transaction after publish, using the `Publisher` that `init` sent you:

1. `display_registry::new_with_publisher<PACKAGE_ID::nft::MyNFT>(registry, &mut publisher, ctx)` returns `(Display<MyNFT>, DisplayCap<MyNFT>)`; `registry` is the shared object `0xd`.
2. `display_registry::set(&mut display, &cap, key, value)` for `name` = `{name}`, `description` = `{description}`, `image_url` = `{url}`.
3. `display_registry::share(display)`, and keep the `DisplayCap` (transfer it to yourself).

Do these as one programmable transaction block. Details and the exact signatures: the Display V2 entry in `skills/sui-developer/SKILL.md`.

## Key Components

### NFT Struct
- `id: UID` - Unique object identifier
- `name: String` - NFT name
- `description: String` - NFT description
- `url: Url` - Image/media URL

### Functions
- `mint(name, description, url)` - Create a new NFT
- `update_description(nft, new_description)` - Update NFT metadata
- `burn(nft)` - Destroy an NFT

## Usage Example

After deployment, mint an NFT:
```bash
sui client call --package <PACKAGE_ID> --module nft --function mint \
  --args "My NFT" "A cool NFT" "https://example.com/image.png" \
  --gas-budget 10000000
```
