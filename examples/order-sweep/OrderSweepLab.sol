// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ERC20, IERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

contract TestToken is ERC20 {
    constructor(address payer) ERC20("Lab Token", "LAB") {
        _mint(payer, 1000 * 10 ** decimals());
    }
}

contract OrderWallet {
    using SafeERC20 for IERC20;

    address private immutable factory = msg.sender;

    error OnlyFactory();

    function forward(IERC20 token, address treasury, uint256 amount) external {
        if (msg.sender != factory) revert OnlyFactory();
        token.safeTransfer(treasury, amount);
    }
}

contract OrderFactory {
    bytes32 private immutable initCodeHash = keccak256(type(OrderWallet).creationCode);
    mapping(address wallet => mapping(IERC20 token => uint256)) public swept;

    function saltFor(address treasury, bytes32 path) private pure returns (bytes32) {
        return keccak256(abi.encode(treasury, path));
    }

    function predict(address treasury, bytes32 path) public view returns (address) {
        require(treasury != address(0));
        bytes32 digest = keccak256(abi.encodePacked(
            hex"ff", address(this), saltFor(treasury, path), initCodeHash
        ));
        return address(uint160(uint256(digest)));
    }

    function predictMany(address treasury, bytes32[] calldata paths)
        external view returns (address[] memory wallets)
    {
        wallets = new address[](paths.length);
        for (uint256 i; i < paths.length; ++i) {
            wallets[i] = predict(treasury, paths[i]);
        }
    }

    function sweep(address treasury, IERC20 token, bytes32[] calldata paths) external {
        for (uint256 i; i < paths.length; ++i) {
            address wallet = predict(treasury, paths[i]);
            uint256 amount = token.balanceOf(wallet);
            if (amount == 0) continue;

            if (wallet.code.length == 0) {
                OrderWallet deployed = new OrderWallet{salt: saltFor(treasury, paths[i])}();
                assert(address(deployed) == wallet);
            }
            swept[wallet][token] += amount;
            OrderWallet(wallet).forward(token, treasury, amount);
        }
    }
}
