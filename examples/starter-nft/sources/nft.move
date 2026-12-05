/// A simple NFT module (Display is registered after publish, see README)
#[allow(lint(self_transfer))]
module starter_nft::nft {
    use std::string::{String};
    use std::ascii;
    use sui::url::{Self, Url};
    use sui::package;

    // ====== Error Codes ======
    #[allow(unused_const)]
    const ENotOwner: u64 = 0;

    // ====== Structs ======

    /// One-time witness for module initialization
    public struct NFT has drop {}

    /// NFT object with metadata
    public struct MyNFT has key, store {
        id: UID,
        name: String,
        description: String,
        url: Url,
    }

    // ====== Module Initializer ======

    /// Claim the `Publisher` for this package. Display is not created here:
    /// Display V2 needs the shared `DisplayRegistry` (0xd), which `init`
    /// cannot receive, and `display::new_with_fields` aborts on current
    /// framework versions. See README "Register Display after publish".
    fun init(otw: NFT, ctx: &mut TxContext) {
        let publisher = package::claim(otw, ctx);
        transfer::public_transfer(publisher, ctx.sender());
    }

    // ====== Public Functions ======

    /// Mint a new NFT
    public fun mint(
        name: String,
        description: String,
        url: String,
        ctx: &mut TxContext
    ) {
        let nft = MyNFT {
            id: object::new(ctx),
            name,
            description,
            url: url::new_unsafe(ascii::string(*url.as_bytes())),
        };
        transfer::public_transfer(nft, ctx.sender());
    }

    /// Update NFT description (only owner can do this)
    public fun update_description(
        nft: &mut MyNFT,
        new_description: String,
    ) {
        nft.description = new_description;
    }

    /// Burn an NFT
    public fun burn(nft: MyNFT) {
        let MyNFT { id, name: _, description: _, url: _ } = nft;
        object::delete(id);
    }

    // ====== View Functions ======

    public fun name(nft: &MyNFT): String {
        nft.name
    }

    public fun description(nft: &MyNFT): String {
        nft.description
    }

    public fun url(nft: &MyNFT): Url {
        nft.url
    }
}
